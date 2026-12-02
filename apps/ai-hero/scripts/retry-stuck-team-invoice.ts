import { Redis } from '@upstash/redis'
import Stripe from 'stripe'

import { retainAcceptedTeamInvoiceUntil, TEAM_INVOICE_RECONCILE_AFTER_MS } from '../src/lib/team-invoice/accepted-team-invoice'
import { retryStuckTeamInvoice } from '../src/lib/team-invoice/create-team-invoice'
import { createAndSendTeamInvoice } from '../src/lib/team-invoice/stripe-team-invoice'
import {
	acceptedFirstAttemptKey,
	orderKeyPattern,
	readTeamInvoiceReceipt,
	teamInvoiceRedisStorage,
} from '../src/lib/team-invoice/team-invoice-redis'

const [orderKey, flag, ...rest] = process.argv.slice(2)
if (
	!orderKey ||
	!orderKeyPattern.test(orderKey) ||
	(flag && flag !== '--retry') ||
	rest.length
) {
	throw new Error(
		'Usage: tsx scripts/retry-stuck-team-invoice.ts ORDER_KEY [--retry]',
	)
}
if (
	!process.env.UPSTASH_REDIS_REST_URL ||
	!process.env.UPSTASH_REDIS_REST_TOKEN
) {
	throw new Error('Inject the intended Redis URL and credential first')
}

const redis = Redis.fromEnv()
const storage = teamInvoiceRedisStorage(redis)
const attemptKey = acceptedFirstAttemptKey(orderKey)
const [order, completed, firstAttempt, receipt] = await Promise.all([
	storage.accepted.get(orderKey),
	storage.idempotency.get(orderKey),
	redis.get<number>(attemptKey),
	readTeamInvoiceReceipt(redis, orderKey),
])
console.log(
	JSON.stringify({
		orderKey,
		status:
			completed?.kind ??
			(!order
				? 'not-found'
				: firstAttempt === null
					? 'awaiting-confirmation'
					: 'attempted'),
		acceptedAt: order?.startedAt,
		firstAttempt,
		seats: order?.request.seats,
		totalCents: receipt?.amount ?? order?.priceLock.amount,
		invoiceId: receipt?.invoiceId,
	}),
)

if (flag === '--retry') {
	// The operator must first reconcile in Stripe and verify that the scope and
	// billing details are still correct. Never set this for scheduled runs.
	if (process.env.TEAM_INVOICE_RECONCILED !== orderKey) {
		throw new Error(
			'First reconcile this order in Stripe. Set TEAM_INVOICE_RECONCILED to its exact order key to confirm.',
		)
	}
	const key = process.env.STRIPE_SECRET_TOKEN
	if (!key)
		throw new Error(
			'Inject the matching Stripe secret for the intended Redis store',
		)
	const stripe = new Stripe(key, {
		apiVersion: '2024-06-20' as Stripe.LatestApiVersion,
		timeout: 10_000,
		maxNetworkRetries: 0,
	})
	try {
		const result = await retryStuckTeamInvoice(
			orderKey,
			{
				...storage,
				now: () => new Date(),
				createInvoice: (input) => createAndSendTeamInvoice(stripe, input),
				log: (event, data) => console.log(JSON.stringify({ event, ...data })),
			},
			async (accepted) => {
				const attempt = await redis.get<number>(attemptKey)
				if (
					typeof attempt !== 'number' ||
					!Number.isSafeInteger(attempt) ||
					Date.now() - attempt < TEAM_INVOICE_RECONCILE_AFTER_MS
				) {
					throw new Error(
						'Only confirmed attempts at least 20 hours old can be reset; use the original link or reconcile in Stripe instead',
					)
				}
				// Refuse a Stripe account that does not own the locked catalog product.
				await stripe.products.retrieve(accepted.priceLock.stripeProductId)
				const existing = await stripe.invoices.search({
					query: `metadata['orderKey']:'${orderKey}'`,
					limit: 1,
				})
				if (existing.data.length || existing.has_more) {
					throw new Error(
						'An invoice already exists. Resolve it in Stripe; this command will not create a duplicate.',
					)
				}
				// Replace the stale marker atomically. A crash before issuance must
				// not leave the order looking like it never passed verification.
				const reset = await redis.set(attemptKey, Date.now(), {
					xx: true,
					exat: Math.floor(
						retainAcceptedTeamInvoiceUntil(accepted.priceLock) / 1000,
					),
				})
				if (reset !== 'OK')
					throw new Error('Attempt marker disappeared; inspect the order again')
			},
		)
		console.log(JSON.stringify({ orderKey, result: result.kind }))
		if (result.kind !== 'sent') process.exitCode = 1
	} catch (error) {
		// Do not print Stripe request payloads or billing details in a terminal.
		console.error(
			error instanceof Stripe.errors.StripeError
				? 'Stripe refused the retry. Check Stripe logs and reconcile again before another attempt.'
				: error instanceof Error
					? error.message
					: 'Retry failed',
		)
		process.exitCode = 1
	}
}
