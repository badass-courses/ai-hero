import { NextRequest } from 'next/server'
import { env } from '@/env.mjs'
import { resolveCheckoutCancelUrl } from '@/lib/checkout-cancel-url'
import { resolveCheckoutOrganization } from '@/lib/checkout-organization.server'
import { isPrivateCompReference } from '@/lib/coupon-batches/namespace'
import { couponTryRefused } from '@/lib/coupon-tries'
import {
	authorizeExclusiveCouponSelection,
	type ExclusiveCouponAuthorizationAdapter,
} from '@/lib/exclusive-coupon-authorization'
import { isTeamCheckout } from '@/lib/purchase-guardrails'

import { AUTHORITATIVE_PPP_OFFER_ID } from '@coursebuilder/commerce/authoritative-price'

type ProtectCourseBuilderRequestOptions = {
	adapter: ExclusiveCouponAuthorizationAdapter & {
		getPurchase?: (purchaseId: string) => Promise<{
			userId?: string | null
			productId?: string
			status?: string
		} | null>
	}
	verifiedUserId?: string
	onPaidCouponUsedUp?: () => void
	onAuthoritativeQuote?: () => void
	/**
	 * Products the app's authoritative-price hook prices. Their only client
	 * input is the PPP consent (`AUTHORITATIVE_PPP_OFFER_ID`); every coupon
	 * selector is dropped and no server-computed coupon is attached.
	 */
	authoritativeProductIds?: ReadonlySet<string>
	resolveServerComputedMerchantCoupon?: (input: {
		productId: string
		quantity: number
		verifiedUserId?: string
		country: string
	}) => Promise<{ id: string; type?: string | null } | null>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

const stringValue = (value: unknown) =>
	typeof value === 'string' && value.length > 0 ? value : undefined

const numberValue = (value: unknown) => {
	if (value === undefined || value === null || value === '') return 1
	const number = typeof value === 'number' ? value : Number(value)
	return Number.isFinite(number) ? number : 0
}

const SENSITIVE_CHECKOUT_KEYS = [
	'productId',
	'quantity',
	'couponId',
	'usedCouponId',
	'userId',
	'bulk',
	'upgradeFromPurchaseId',
	'organizationId',
	'country',
] as const

const normalizeSensitiveCheckoutParams = (url: URL) => {
	for (const key of SENSITIVE_CHECKOUT_KEYS) {
		const values = url.searchParams.getAll(key)
		if (values.length === 0) continue
		const canonicalValue = values.at(-1)
		url.searchParams.delete(key)
		if (canonicalValue !== undefined) {
			url.searchParams.set(key, canonicalValue)
		}
	}
}

const requestWithJsonBody = (
	request: NextRequest,
	body: Record<string, unknown>,
) => {
	const headers = new Headers(request.headers)
	headers.set('content-type', 'application/json')
	headers.delete('content-length')

	return new NextRequest(request.url, {
		method: request.method,
		headers,
		body: JSON.stringify(body),
	})
}

const requestWithUrl = async (request: NextRequest, url: URL) => {
	const headers = new Headers(request.headers)
	headers.delete('content-length')
	const body =
		request.method === 'GET' || request.method === 'HEAD'
			? undefined
			: await request.clone().arrayBuffer()

	return new NextRequest(url, {
		method: request.method,
		headers,
		...(body && body.byteLength > 0 ? { body } : {}),
	})
}

const couponSelectorParams = [
	'coupon',
	'couponId',
	'usedCouponId',
	'merchantCouponId',
	'code',
] as const

const parsePricesFormattedBody = async (request: NextRequest) => {
	const contentType = request.headers.get('content-type') ?? ''
	if (contentType.includes('application/json')) {
		try {
			const body: unknown = await request.clone().json()
			return isRecord(body) ? body : null
		} catch {
			return null
		}
	}
	if (contentType.includes('application/x-www-form-urlencoded')) {
		const form = new URLSearchParams(await request.clone().text())
		const body: Record<string, unknown> = Object.fromEntries(form)
		if (body.quantity !== undefined) {
			body.quantity = numberValue(body.quantity)
		}
		if (body.autoApplyPPP !== undefined) {
			body.autoApplyPPP = body.autoApplyPPP !== 'false'
		}
		return body
	}
	return null
}

const protectPricesFormattedRequest = async (
	request: NextRequest,
	{
		adapter,
		verifiedUserId,
		authoritativeProductIds,
		onPaidCouponUsedUp,
		onAuthoritativeQuote,
	}: ProtectCourseBuilderRequestOptions,
) => {
	const body = await parsePricesFormattedBody(request)
	if (!body) return request

	for (const key of couponSelectorParams) {
		if (isPrivateCompReference(body[key])) delete body[key]
	}
	if (
		isRecord(body.merchantCoupon) &&
		isPrivateCompReference(body.merchantCoupon.id)
	)
		delete body.merchantCoupon

	if (verifiedUserId) body.userId = verifiedUserId
	else delete body.userId

	const productId = stringValue(body.productId)
	if (!productId) return requestWithJsonBody(request, body)

	if (authoritativeProductIds?.has(productId)) {
		onAuthoritativeQuote?.()
		// The hook decides the price. The PPP toggle echoes the offer id as the
		// buyer's consent; nothing else the client sends selects a discount.
		const merchantCoupon = isRecord(body.merchantCoupon)
			? body.merchantCoupon
			: undefined
		if (merchantCoupon?.id !== AUTHORITATIVE_PPP_OFFER_ID)
			delete body.merchantCoupon
		delete body.couponId
		delete body.code
		delete body.country
		// No upgrade path: a credit replaces the upgrade discount.
		delete body.upgradeFromPurchaseId
		return requestWithJsonBody(request, body)
	}

	for (const key of ['couponId', 'code']) {
		if (await couponTryRefused(body[key])) delete body[key]
	}
	const urlCode = stringValue(request.nextUrl.searchParams.get('code'))

	const merchantCoupon = isRecord(body.merchantCoupon)
		? body.merchantCoupon
		: undefined
	const decision = await authorizeExclusiveCouponSelection({
		adapter,
		verifiedUserId,
		productId,
		quantity: numberValue(body.quantity),
		team: body.bulk === true,
		requestedMerchantCouponId: stringValue(merchantCoupon?.id),
		requestedSiteCouponId:
			stringValue(body.couponId) ??
			stringValue(body.code) ??
			((await couponTryRefused(urlCode)) ? undefined : urlCode),
	})

	if (decision.paidCouponUsedUp) {
		onPaidCouponUsedUp?.()
		delete body.code
		delete body.merchantCoupon
		body.couponId = decision.entitlementCouponId
		if (decision.entitlementMerchantCouponId) {
			body.merchantCoupon = await adapter.getMerchantCoupon(
				decision.entitlementMerchantCouponId,
			)
		}
	}

	if (!decision.authorized) {
		delete body.merchantCoupon
		delete body.couponId
		delete body.usedCouponId
		delete body.code
		const url = new URL(request.url)
		url.searchParams.delete('code')
		if (url.href !== request.url) request = await requestWithUrl(request, url)
		// A PPP selection is stripped, not honored; the client disables
		// autoApplyPPP while its PPP box is checked, so re-enable it and let
		// server pricing re-derive PPP from the trusted country.
		if (decision.requestedPPP) {
			body.autoApplyPPP = true
		}
	}

	return requestWithJsonBody(request, body)
}

const protectCheckoutRequest = async (
	request: NextRequest,
	{
		adapter,
		verifiedUserId,
		authoritativeProductIds,
		resolveServerComputedMerchantCoupon,
		onPaidCouponUsedUp,
	}: ProtectCourseBuilderRequestOptions,
) => {
	// Vercel country is trusted; the checkout query is caller-controlled.
	const trustedCountry =
		request.headers.get('x-vercel-ip-country') ||
		process.env.DEFAULT_COUNTRY ||
		'US'
	const url = new URL(request.url)
	normalizeSensitiveCheckoutParams(url)
	url.searchParams.set(
		'cancelUrl',
		resolveCheckoutCancelUrl(
			env.NEXT_PUBLIC_URL,
			url.searchParams.get('cancelUrl') ?? '',
		),
	)
	// Legacy checkout prefers query country, so never forward the caller value.
	url.searchParams.delete('country')
	if (verifiedUserId) url.searchParams.set('userId', verifiedUserId)
	else url.searchParams.delete('userId')

	const requestedOrg = stringValue(url.searchParams.get('organizationId'))
	url.searchParams.delete('organizationId')
	const organizationId = await resolveCheckoutOrganization(verifiedUserId, requestedOrg)
	if (organizationId) url.searchParams.set('organizationId', organizationId)

	const productId = stringValue(url.searchParams.get('productId'))
	if (!productId) return requestWithUrl(request, url)
	const quantity = numberValue(url.searchParams.get('quantity') ?? 1)
	const team = quantity >= 2 || isTeamCheckout(url.searchParams.get('bulk'))
	// Seats for other people never replace a purchase of the buyer's own.
	if (team) url.searchParams.delete('upgradeFromPurchaseId')

	if (authoritativeProductIds?.has(productId)) {
		// The hook re-prices server-side from the trusted country. Only the PPP
		// consent id passes; no coupon selector or server-computed coupon does.
		if (url.searchParams.get('couponId') !== AUTHORITATIVE_PPP_OFFER_ID)
			url.searchParams.delete('couponId')
		url.searchParams.delete('usedCouponId')
		url.searchParams.delete('code')
		// No upgrade path: the credit replaces the upgrade discount, and Course
		// Builder refuses an authoritative upgrade outright.
		url.searchParams.delete('upgradeFromPurchaseId')
		// These teams start at two seats. One seat is priced as the buyer's own.
		if (quantity < 2) url.searchParams.set('bulk', 'false')
		return requestWithUrl(request, url)
	}

	for (const key of ['usedCouponId', 'code']) {
		if (await couponTryRefused(url.searchParams.get(key)))
			url.searchParams.delete(key)
	}

	const decision = await authorizeExclusiveCouponSelection({
		adapter,
		verifiedUserId,
		productId,
		quantity,
		team,
		requestedMerchantCouponId: stringValue(url.searchParams.get('couponId')),
		requestedSiteCouponId:
			stringValue(url.searchParams.get('usedCouponId')) ??
			stringValue(url.searchParams.get('code')),
	})

	if (decision.paidCouponUsedUp) {
		onPaidCouponUsedUp?.()
		url.searchParams.delete('code')
		url.searchParams.delete('couponId')
		if (decision.entitlementMerchantCouponId) {
			url.searchParams.set('couponId', decision.entitlementMerchantCouponId)
		}
	}

	if (decision.authorized && decision.entitlementCouponId) {
		url.searchParams.set('usedCouponId', decision.entitlementCouponId)
	}

	if (!decision.authorized) {
		url.searchParams.delete('couponId')
		url.searchParams.delete('usedCouponId')
		url.searchParams.delete('code')
		url.searchParams.delete('merchantCoupon')

		const serverComputedCoupon =
			decision.paidCouponUsedUp && !decision.requestedPPP && quantity < 2
				? null
				: await resolveServerComputedMerchantCoupon?.({
						productId,
						quantity,
						verifiedUserId,
						country: trustedCountry,
					})
		if (
			serverComputedCoupon?.type === 'bulk' ||
			(serverComputedCoupon?.type === 'ppp' && decision.requestedPPP)
		) {
			url.searchParams.set('couponId', serverComputedCoupon.id)
		}
	}

	// PPP is opt-in: it region-locks the purchase, so the buyer must select it.
	// Legacy checkout hardcodes autoApplyPPP and re-derives PPP from the query
	// country (falling back to the trusted header), so without an explicit PPP
	// selection pin the query country to a non-PPP value. The one exemption is
	// upgrading the caller's own region-restricted (PPP) purchase to another
	// product, which legitimately re-applies PPP — a forged
	// upgradeFromPurchaseId must not unpin the country. Upgrading it to the same
	// product lifts the restriction, so that is never sold at a PPP price.
	const upgradeFromPurchaseId = stringValue(
		url.searchParams.get('upgradeFromPurchaseId'),
	)
	const upgradePurchase =
		upgradeFromPurchaseId && verifiedUserId
			? await adapter.getPurchase?.(upgradeFromPurchaseId)
			: null
	const upgradesOwnRestrictedPurchase =
		upgradePurchase?.userId === verifiedUserId &&
		upgradePurchase?.status === 'Restricted'
	const liftsRestriction =
		upgradesOwnRestrictedPurchase && upgradePurchase?.productId === productId
	if (
		liftsRestriction ||
		(!decision.requestedPPP && !upgradesOwnRestrictedPurchase)
	) {
		url.searchParams.set('country', 'US')
	}

	return requestWithUrl(request, url)
}

/**
 * Protect the two legacy Course Builder commerce actions before the package
 * parses caller-controlled identity and coupon selectors.
 */
export async function protectCourseBuilderRequest(
	request: NextRequest,
	options: ProtectCourseBuilderRequestOptions,
): Promise<NextRequest> {
	const pathname = request.nextUrl.pathname
	if (
		pathname.endsWith('/prices-formatted') ||
		pathname.includes('/checkout/')
	) {
		const url = new URL(request.url)
		let changed = false
		for (const key of couponSelectorParams) {
			if (url.searchParams.getAll(key).some(isPrivateCompReference)) {
				url.searchParams.delete(key)
				changed = true
			}
		}
		if (changed) request = await requestWithUrl(request, url)
	}
	if (pathname.endsWith('/prices-formatted')) {
		return protectPricesFormattedRequest(request, options)
	}
	if (pathname.includes('/checkout/')) {
		return protectCheckoutRequest(request, options)
	}
	return request
}
