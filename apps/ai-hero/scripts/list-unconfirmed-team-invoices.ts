import { Redis } from '@upstash/redis'
import { unconfirmedAcceptedTeamInvoices } from '../src/lib/team-invoice/team-invoice-redis'

// From apps/ai-hero, with Redis credentials injected:
// pnpm exec tsx scripts/list-unconfirmed-team-invoices.ts
// Use --include-billing-email only in a private operator terminal.
const args = process.argv.slice(2)
if (args.some((arg) => arg !== '--include-billing-email')) {
	throw new Error(
		'Usage: tsx scripts/list-unconfirmed-team-invoices.ts [--include-billing-email]',
	)
}
if (
	!process.env.UPSTASH_REDIS_REST_URL ||
	!process.env.UPSTASH_REDIS_REST_TOKEN
) {
	throw new Error(
		'Inject the intended Redis URL and read-only credential first',
	)
}
const redis = Redis.fromEnv()
for await (const {
	orderKey,
	order,
	firstAttempt,
} of unconfirmedAcceptedTeamInvoices(redis)) {
	console.log(
		JSON.stringify({
			orderKey,
			acceptedAt: order.startedAt,
			productId: order.request.productId,
			seats: order.request.seats,
			amountCents: order.priceLock.amount,
			currency: order.priceLock.currency,
			status:
				firstAttempt === null
					? 'awaiting-confirmation'
					: 'check-stripe-before-invoicing',
			...(args.includes('--include-billing-email') && {
				billingEmail: order.request.billingEmail,
			}),
		}),
	)
}
