import { ParsedUrlQuery } from 'querystring'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { PriceWentUp } from '@/app/(commerce)/_components/price-went-up'
import { stripeProvider } from '@/coursebuilder/stripe-provider'
import { courseBuilderAdapter } from '@/db'
import { env } from '@/env.mjs'
import { AUTHORITATIVE_PRODUCT_IDS } from '@/lib/c5-pricing/decision'
import { expireC5SiblingSessions } from '@/lib/c5-pricing/server-checkout'
import { resolveCheckoutCancelUrl } from '@/lib/checkout-cancel-url'
import { checkoutEnrollmentRefusal } from '@/lib/checkout-enrollment'
import { CHECKOUT_LOGIN_BROWSER_COOKIE } from '@/lib/checkout-login-browser-session'
import { checkoutLoginHandoffStore } from '@/lib/checkout-login-handoff-store'
import { resolveCheckoutOrganization } from '@/lib/checkout-organization.server'
import { addKitSubscriberToCheckoutAttribution } from '@/lib/checkout-subscriber-attribution'
import { couponTryRefused } from '@/lib/coupon-tries'
import { KIT_ATTRIBUTION_COOKIE } from '@/lib/kit-attribution-cookie'
import { paidCouponPricingView } from '@/lib/paid-coupon-pricing-view'
import { createLoggedInCheckoutSession } from '@/lib/logged-in-checkout-provider'
import { resolveLoggedInCheckoutPricing } from '@/lib/logged-in-checkout-pricing'
import { loadOwnedPlaces } from '@/lib/owned-places'
import { getSaleProduct } from '@/lib/product-sale'
import {
	alreadyOwnPath,
	authoritativeWindowRefusalPath,
	duplicatePurchaseGuard,
	INVALID_QUANTITY_PATH,
	parseCheckoutQuantity,
} from '@/lib/purchase-guardrails'
import { getSubscriptionStatus } from '@/lib/subscriptions'
import { getServerAuthSession } from '@/server/auth'

import { buildCheckoutAttribution } from '@coursebuilder/commerce/checkout-attribution'
import { CheckoutParamsSchema } from '@coursebuilder/commerce/stripe-checkout'

export const dynamic = 'force-dynamic'

const readJsonCookie = (value: string | undefined) => {
	if (!value) return {}
	try {
		return JSON.parse(decodeURIComponent(value)) as Record<string, unknown>
	} catch {
		return {}
	}
}

export default async function LoginPage({
	searchParams,
}: {
	searchParams: Promise<ParsedUrlQuery>
}) {
	await headers()
	const rawSearchParams = await searchParams
	// Same strict rule and destination as protectCommerceRequest.
	const { quantity } = rawSearchParams
	if (parseCheckoutQuantity(String(quantity ?? '')) === null)
		return redirect(INVALID_QUANTITY_PATH)
	const checkoutParams = CheckoutParamsSchema.parse({
		...rawSearchParams,
		cancelUrl:
			typeof rawSearchParams.cancelUrl === 'string'
				? rawSearchParams.cancelUrl
				: '',
	})
	// Checkout's rule too: these teams start at two seats, so one is the buyer's.
	if (
		AUTHORITATIVE_PRODUCT_IDS.has(checkoutParams.productId) &&
		checkoutParams.quantity < 2
	)
		checkoutParams.bulk = false
	const { session } = await getServerAuthSession()
	const user = session?.user
	const headersList = await headers()
	const trustedCountry =
		headersList.get('x-vercel-ip-country') ||
		process.env.DEFAULT_COUNTRY ||
		'US'

	if (!user) {
		return redirect('/login')
	}

	const { hasActiveSubscription } = await getSubscriptionStatus(user.id)

	if (hasActiveSubscription) {
		return redirect(`/subscribe/already-subscribed`)
	}

	if (await couponTryRefused(checkoutParams.usedCouponId))
		checkoutParams.usedCouponId = undefined

	const product = await getSaleProduct(checkoutParams.productId)
	if (!product) {
		return redirect('/subscribe/error?reason=product-unavailable')
	}
	// The buyer was signed out until now, so nobody could check this before.
	const ownership = duplicatePurchaseGuard({
		productType: product.type,
		quantity: checkoutParams.quantity,
		team: checkoutParams.bulk,
		existing: await loadOwnedPlaces(user.id, checkoutParams.productId),
		regionalCouponApplied: false,
		upgradeFromPurchaseId: checkoutParams.upgradeFromPurchaseId,
	})
	if (ownership === 'already-own')
		return redirect(alreadyOwnPath(checkoutParams.productId))
	// This page creates its own Stripe session, so it asks again: enrollment
	// can close, or the last seat can sell, while the buyer signs in.
	const enrollmentRefusal = await checkoutEnrollmentRefusal({
		product,
		productId: checkoutParams.productId,
		quantity: checkoutParams.quantity,
		verifiedUserId: user.id,
		couponId: checkoutParams.couponId,
		usedCouponId: checkoutParams.usedCouponId,
	})
	if (enrollmentRefusal) return redirect(enrollmentRefusal)

	// Rebuild attribution after auth. The login callback can be a second
	// checkout-session creation point, so it must preserve the same attribution
	// payload as the initial checkout action.
	//
	// Do not merge raw checkout callback query params into attributionSnapshot here.
	// Stripe metadata values have a small hard limit, around 500 characters.
	// The callback query includes checkout plumbing like productId, couponId,
	// cancelUrl, country, and ip_address. Merging those into attributionSnapshot
	// can make Stripe reject session creation, which strands the user after magic
	// login instead of redirecting to Stripe. Only carry bounded landing-page
	// params that were captured into ft_attr before checkout.
	const cookieStore = await cookies()
	const shortlinkRef = cookieStore.get('sl_ref')?.value
	const firstTouch = readJsonCookie(cookieStore.get('ft_attr')?.value)
	const lastTouch = readJsonCookie(cookieStore.get('lt_attr')?.value)
	const checkoutAttribution = addKitSubscriberToCheckoutAttribution({
		checkoutAttribution: buildCheckoutAttribution({
			firstTouch,
			lastTouch,
			shortlinkRef,
			selfReportedSource: checkoutParams.selfReportedSource,
		}),
		rawSubscriberId:
			cookieStore.get(KIT_ATTRIBUTION_COOKIE)?.value ??
			cookieStore.get('ck_subscriber_id')?.value,
	})

	const organizationId = await resolveCheckoutOrganization(
		user.id,
		checkoutParams.organizationId ?? headersList.get('x-organization-id'),
	)

	const pricing = await resolveLoggedInCheckoutPricing({
		adapter: courseBuilderAdapter,
		handoffStore: checkoutLoginHandoffStore,
		verifiedUserId: user.id,
		checkoutParams,
		checkoutHandoffToken:
			typeof rawSearchParams.checkoutHandoff === 'string'
				? rawSearchParams.checkoutHandoff
				: undefined,
		browserSession: cookieStore.get(CHECKOUT_LOGIN_BROWSER_COOKIE)?.value,
		trustedCountry,
		handoffSecret: env.NEXTAUTH_SECRET,
		authoritativeProductIds: AUTHORITATIVE_PRODUCT_IDS,
	})
	if (pricing.kind === 'completed') {
		return redirect(pricing.redirect)
	}
	if (pricing.kind === 'rejected') {
		return redirect(
			`/subscribe/error?reason=${encodeURIComponent(pricing.reason)}`,
		)
	}

	const authorizedCheckoutParams = {
		...checkoutParams,
		userId: user.id,
		country: pricing.country,
		couponId: pricing.couponId,
		usedCouponId: pricing.usedCouponId,
		organizationId,
		...checkoutAttribution,
		cancelUrl: resolveCheckoutCancelUrl(
			env.NEXT_PUBLIC_URL,
			checkoutParams.cancelUrl,
		),
	}

	const providerResult = await createLoggedInCheckoutSession({
		provider: stripeProvider,
		adapter: paidCouponPricingView(courseBuilderAdapter),
		handoffStore: checkoutLoginHandoffStore,
		claim: pricing.claim,
		handoffPayload: pricing.checkoutHandoff.valid
			? pricing.checkoutHandoff.payload
			: undefined,
		checkoutParams: authorizedCheckoutParams,
		trustedCountry: pricing.country,
	})
	// They choose again from the course page, which knows them now.
	if (providerResult.priceWentUp)
		return (
			<PriceWentUp
				{...providerResult.priceWentUp}
				backHref={authorizedCheckoutParams.cancelUrl}
			/>
		)
	if (providerResult.kind === 'failure') {
		return redirect(
			authoritativeWindowRefusalPath(providerResult.failure.code) ??
				`/subscribe/error?reason=${encodeURIComponent(providerResult.failure.code)}`,
		)
	}
	if (AUTHORITATIVE_PRODUCT_IDS.has(checkoutParams.productId)) {
		await expireC5SiblingSessions({
			userId: user.id,
			productId: checkoutParams.productId,
			keepSessionId: providerResult.providerSessionId,
		})
	}
	return redirect(providerResult.redirect)
}
