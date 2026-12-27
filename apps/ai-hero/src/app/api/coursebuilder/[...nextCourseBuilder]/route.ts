import {
	GET as courseBuilderGET,
	POST as coreCourseBuilderPOST,
	commercePricingHandlers,
	type CourseBuilderRouteContext,
} from '@/coursebuilder/course-builder-config'
import { withClickedTotal } from '@/coursebuilder/clicked-total'
import {
	authoritativeCheckoutProduct,
	isProtectedCommerceRequest,
	protectCommerceRequest,
} from '@/coursebuilder/protect-commerce-request'
import { stripeProvider } from '@/coursebuilder/stripe-provider'
import { env } from '@/env.mjs'
import { isPreviewDeployment } from '@/lib/preview-deployment.mjs'
import { skipPreviewEffect } from '@/lib/preview-effects'
import { CHECKOUT_ASYNC_PAYMENT_SUCCEEDED_EVENT } from '@/inngest/events/checkout-async-payment'
import { INVOICE_SHORTFALL_RECONCILE_EVENT } from '@/inngest/events/invoice-shortfall'
import { inngest } from '@/inngest/inngest.server'
import { withoutContent } from '@/lib/cohort-client-shape'
import { createdCheckoutSessionId } from '@/lib/c5-pricing/checkout-siblings'
import { expireC5SiblingSessions } from '@/lib/c5-pricing/server-checkout'
import {
	trustedCountryFromHeaders,
	withTrustedPricingCountry,
} from '@/lib/c5-pricing/trusted-country'
import { authoritativeWindowRefusalPath } from '@/lib/purchase-guardrails'
import { EARLY_ACCESS } from '@/lib/team-invoice/early-access'
import { withSkill } from '@/server/with-skill'
import { emitBuyPath } from '@/lib/buy-path/server'
import { signBuyPathToken } from '@/lib/buy-path/token'
import { buyPathIdSchema } from '@/lib/buy-path/schema'
import { log } from '@/server/logger'
import { withCheckoutTelemetry } from '@/lib/buy-path/checkout-context'
import { installBuyPathLegacyAliases } from '@/lib/buy-path/legacy-logger'
import {
	isTranscriptionCallback,
	verifyTranscriptionCallback,
} from '@/lib/transcription-callback-signature'

import { StripePaymentAdapter } from '@coursebuilder/commerce/stripe-provider'
import { isValidSkillSecret } from '@coursebuilder/utils/skill-secret'
import type { NextRequest } from 'next/server'

installBuyPathLegacyAliases()

type CashBalanceEventType =
	| 'cash_balance.funds_available'
	| 'customer_cash_balance_transaction.created'

const isCashBalanceEvent = (type: string): type is CashBalanceEventType =>
	type === 'cash_balance.funds_available' ||
	type === 'customer_cash_balance_transaction.created'

const stripe = (stripeProvider.options.paymentsAdapter as StripePaymentAdapter)
	.stripe

async function dispatchCashBalanceReconciliation(request: Request) {
	const signature = request.headers.get('stripe-signature')
	if (!signature) return

	const rawBody = await request.text()
	const stripeEvent = stripe.webhooks.constructEvent(
		rawBody,
		signature,
		env.STRIPE_WEBHOOK_SECRET,
	)
	if (
		stripeEvent.type === 'invoice.payment_succeeded' &&
		stripeEvent.data.object.metadata?.accessProvisioning === EARLY_ACCESS
	) {
		// Gate on the signed snapshot before any early-access DB or Stripe call.
		// Ordinary payments must not depend on early-access infrastructure.
		const { reconcileEarlyAccessPayment } =
			await import('@/lib/team-invoice/early-access-server')
		await reconcileEarlyAccessPayment(stripeEvent.data.object.id)
	}
	if (stripeEvent.type === 'checkout.session.completed') {
		const session = stripeEvent.data.object
		try {
			await emitBuyPath(
				{
					buyPathId: session.id,
					purchaseId: null,
					productId: session.metadata?.productId ?? null,
					userId: session.metadata?.userId ?? null,
					paymentAt: stripeEvent.created * 1000,
				},
				'webhook_received',
				{
					...(typeof session.amount_total === 'number'
						? { amountCents: session.amount_total }
						: {}),
				},
			)
		} catch {
			// Neither telemetry nor its error sink may block gift settlement.
			try {
				await log.error('buy_path.webhook_telemetry_failed', {
					buyPathId: session.id,
				})
			} catch {
				/* Best effort only. */
			}
		}
	}
	// Course Builder only logs these. A bank transfer landed: fulfill it. Sent
	// before gift settlement, so a Stripe read failure there cannot hold it up;
	// a redelivery reuses the Stripe event id and is deduped.
	if (
		stripeEvent.type === 'checkout.session.async_payment_succeeded' &&
		stripeEvent.data.object.mode === 'payment'
	) {
		await inngest.send({
			id: stripeEvent.id,
			name: CHECKOUT_ASYNC_PAYMENT_SUCCEEDED_EVENT,
			data: {
				checkoutSessionId: stripeEvent.data.object.id,
				stripeEventId: stripeEvent.id,
			},
		})
	}
	if (stripeEvent.type === 'checkout.session.async_payment_failed') {
		const session = stripeEvent.data.object
		await log.warn('checkout.async_payment.failed', {
			checkoutSessionId: session.id,
			stripeEventId: stripeEvent.id,
			productId: session.metadata?.productId ?? null,
			amountTotal: session.amount_total ?? null,
		})
	}
	if (
		stripeEvent.type === 'checkout.session.expired' ||
		stripeEvent.type === 'checkout.session.completed' ||
		stripeEvent.type === 'checkout.session.async_payment_succeeded'
	) {
		const { settleGiftSession } =
			await import('@/lib/c5-pricing/gift-settlement')
		await settleGiftSession(
			await stripe.checkout.sessions.retrieve(stripeEvent.data.object.id),
		)
	}
	if (!isCashBalanceEvent(stripeEvent.type)) return

	const object = stripeEvent.data.object as {
		customer?: string | { id: string }
	}
	const customerId =
		typeof object.customer === 'string' ? object.customer : object.customer?.id
	if (!customerId) {
		throw new Error(
			`Stripe ${stripeEvent.type} event ${stripeEvent.id} has no customer`,
		)
	}

	await inngest.send({
		id: stripeEvent.id,
		name: INVOICE_SHORTFALL_RECONCILE_EVENT,
		data: {
			customerId,
			stripeEventId: stripeEvent.id,
			stripeEventType: stripeEvent.type,
		},
	})
}

/** Course Builder runs with the request's trusted country in scope. */
const withTrustedCountry = <T>(request: NextRequest, run: () => T) =>
	withTrustedPricingCountry(trustedCountryFromHeaders(request.headers), run)

// Match a whole action, including arbitrary provider suffixes and encoded
// aliases, but never a longer action name that starts the same way.
function isActionPath(path: string, action: string) {
	try {
		const normalized = decodeURIComponent(path).replace(/\/{2,}/g, '/')
		const base = `/api/coursebuilder/${action}`
		return normalized === base || normalized.startsWith(`${base}/`)
	} catch {
		return true // malformed path: fail closed
	}
}

// Only the canonical GET paths can serve captions; never delegate aliases to
// the package.
const isSrtPath = (path: string) => isActionPath(path, 'srt')

// Only support tooling calls this action, as a plain POST.
const CLAIMED_PATH = '/api/coursebuilder/claimed'
const isClaimedPath = (path: string) => isActionPath(path, 'claimed')

// Not served here: a transfer goes through the invite the recipient accepts,
// which also moves the course access.
const isTransferPath = (path: string) => isActionPath(path, 'transfer')

const isReservedPath = (path: string) =>
	isSrtPath(path) || isClaimedPath(path) || isTransferPath(path)

const courseBuilderGETWithCouponAuthorization = async (
	request: NextRequest,
) => {
	if (isSrtPath(request.nextUrl.pathname)) {
		const { serveSrt } = await import('@/coursebuilder/srt')
		return serveSrt(request.nextUrl)
	}
	const { request: protectedRequest } = await protectCommerceRequest(request)
	if (protectedRequest instanceof Response) return protectedRequest
	return withTrustedCountry(request, () =>
		withClickedTotal(protectedRequest, () =>
			(isProtectedCommerceRequest(request) &&
				!authoritativeCheckoutProduct(protectedRequest)
				? commercePricingHandlers.GET
				: courseBuilderGET)(protectedRequest),
		),
	)
}

const courseBuilderPOSTWithCashBalanceReconciliation = async (
	request: NextRequest,
	context?: CourseBuilderRouteContext,
) => {
	if (isSrtPath(request.nextUrl.pathname)) return new Response(null, { status: 404 })
	// sec-059: an unsigned transcript callback could overwrite any video's transcript.
	if (
		isTranscriptionCallback(request.nextUrl) &&
		!verifyTranscriptionCallback(env.NEXTAUTH_SECRET, request.nextUrl)
	)
		return Response.json('invalid signature', { status: 401 })
	const startedAt = Date.now()
	const webhookRequest = request.clone()
	const {
		request: protectedRequest,
		userId,
		paidCouponUsedUp,
		authoritativeQuote,
	} = await protectCommerceRequest(request)
	if (protectedRequest instanceof Response) return protectedRequest
	const authoritativeProductId = authoritativeCheckoutProduct(protectedRequest)
	const post =
		isProtectedCommerceRequest(request) &&
		!authoritativeProductId &&
		!authoritativeQuote
			? commercePricingHandlers.POST
			: coreCourseBuilderPOST
	const rawPre = request.cookies.get('buy_path_pre')?.value
	const preSessionId =
		rawPre?.startsWith('pre_') && buyPathIdSchema.safeParse(rawPre).success
			? rawPre
			: null
	const { value: response, decisionKind } = await withCheckoutTelemetry(
		preSessionId,
		() =>
			withTrustedCountry(request, () =>
				withClickedTotal(protectedRequest, () =>
					post(protectedRequest, context),
				),
			),
	)
	// The pricing hook refused the enrollment window. Course Builder would send
	// the buyer to a generic page, so say why instead.
	const windowRefusal = authoritativeProductId
		? authoritativeWindowRefusalPath(decisionKind)
		: null
	if (windowRefusal)
		return Response.redirect(new URL(windowRefusal, request.url), 303)
	// Preserve reservation settlement even when the core handler failed.
	if (response.ok || webhookRequest.headers.has('stripe-signature')) {
		try {
			await dispatchCashBalanceReconciliation(webhookRequest)
		} catch (error) {
			if (
				error instanceof Error &&
				error.constructor.name === 'StripeSignatureVerificationError'
			)
				return new Response(null, { status: 400 })
			throw error
		}
	}
	const productId = protectedRequest.nextUrl.pathname.includes('/checkout/')
		? protectedRequest.nextUrl.searchParams.get('productId')
		: null
	const createdSessionId = productId ? createdCheckoutSessionId(response) : null
	if (productId && !createdSessionId && response.ok) {
		await log.error('buy_path.checkout_created', {
			buyPathId: null,
			productId,
			userId: userId ?? null,
			outcome: 'failed',
			field: 'buyPathId',
		})
	}
	if (productId && createdSessionId) {
		try {
			await emitBuyPath(
				{
					buyPathId: createdSessionId,
					preSessionId,
					productId,
					userId: userId ?? null,
					purchaseId: null,
				},
				'checkout_created',
				{
					durationMs: Date.now() - startedAt,
					decisionKind: decisionKind ?? 'legacy',
				},
			)
			await emitBuyPath(
				{
					buyPathId: createdSessionId,
					preSessionId,
					productId,
					userId: userId ?? null,
					purchaseId: null,
				},
				'redirect_to_stripe',
			)
			if (env.NEXTAUTH_SECRET)
				response.headers.append(
					'set-cookie',
					`buy_path_session=${signBuyPathToken({ buyPathId: createdSessionId, preSessionId, productId, userId: userId ?? null, expiresAt: Date.now() + 3600000 }, env.NEXTAUTH_SECRET)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600${request.nextUrl.protocol === 'https:' ? '; Secure' : ''}`,
				)
		} catch {
			await log.error('buy_path.checkout_telemetry_failed', {
				buyPathId: createdSessionId,
				productId,
			})
		}
	}
	if (authoritativeProductId && userId && createdSessionId) {
		await expireC5SiblingSessions({
			userId,
			productId: authoritativeProductId,
			keepSessionId: createdSessionId,
		})
	}
	// A widget refresh returns the formatted product, just like initial pricing.
	if (
		/\/prices-formatted\/?$/.test(request.nextUrl.pathname) &&
		response.ok &&
		response.body
	) {
		const headers = new Headers(response.headers)
		headers.delete('content-length')
		return Response.json(
			withoutContent({ ...(await response.json()), paidCouponUsedUp }),
			{
				status: response.status,
				headers,
			},
		)
	}
	return response
}

// Short-circuit before telemetry, coupon authorization, Stripe or body reads.
function guardPreviewCommerce<Args extends [NextRequest, ...unknown[]]>(
	handler: (...args: Args) => Response | Promise<Response>,
) {
	return async (...args: Args) => {
		if (isPreviewDeployment()) {
			const request = args[0]
			const path = request.nextUrl.pathname
			if (/^\/api\/coursebuilder\/create-magic-link(?:\/|$)/.test(path)) {
				skipPreviewEffect('email')
				return new Response(null, { status: 404 })
			}
			if (request.headers.has('stripe-signature') || /^\/api\/coursebuilder\/webhook\/stripe\/?$/.test(path)) {
				skipPreviewEffect('Stripe webhook')
				return new Response(null, { status: 404 })
			}
			if (/^\/api\/coursebuilder\/(?:checkout|redeem|claimed|transfer|refund)(?:\/|$)/.test(path)) {
				skipPreviewEffect('checkout')
				return new Response(null, { status: 404 })
			}
		}
		return handler(...args)
	}
}

const isSupportClaimedRequest = async (request: NextRequest) =>
	request.method === 'POST' &&
	request.nextUrl.pathname === CLAIMED_PATH &&
	(await isValidSkillSecret(
		request.headers.get('x-skill-secret'),
		process.env.SKILL_SECRET,
	))

// Outermost, so a refused request never reaches logging or any handler.
function guardReserved<Args extends [NextRequest, ...unknown[]]>(
	handler: (...args: Args) => Promise<Response>,
) {
	return async (...args: Args) => {
		const request = args[0]
		const path = request.nextUrl.pathname
		if (isTransferPath(path)) return new Response(null, { status: 404 })
		if (isClaimedPath(path) && !(await isSupportClaimedRequest(request)))
			return new Response(null, { status: 404 })
		return handler(...args)
	}
}

const GETHandler = withSkill(courseBuilderGETWithCouponAuthorization)
const POSTHandler = withSkill(courseBuilderPOSTWithCashBalanceReconciliation)
export const GET = guardReserved(guardPreviewCommerce(GETHandler))
export const POST = guardReserved(guardPreviewCommerce(POSTHandler))

// Preserve Next's implicit HEAD, OPTIONS and 405 behavior for other actions.
export function HEAD(request: NextRequest) {
	if (isReservedPath(request.nextUrl.pathname)) return new Response(null, { status: 404 })
	return GET(request)
}

export function OPTIONS(request: NextRequest) {
	if (isReservedPath(request.nextUrl.pathname)) return new Response(null, { status: 404 })
	return new Response(null, { status: 204, headers: { Allow: 'GET, HEAD, OPTIONS, POST' } })
}

function unsupported(request: NextRequest) {
	return new Response(null, { status: isReservedPath(request.nextUrl.pathname) ? 404 : 405 })
}

export const PUT = unsupported
export const PATCH = unsupported
export const DELETE = unsupported
