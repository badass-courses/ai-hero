import { ParsedUrlQuery } from 'querystring'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { Logo } from '@/components/brand/logo'
import LayoutClient from '@/components/layout-client'
import { Login } from '@/components/login'
import { courseBuilderAdapter } from '@/db'
import { env } from '@/env.mjs'
import { AUTHORITATIVE_PRODUCT_IDS } from '@/lib/c5-pricing/decision'
import {
	CHECKOUT_LOGIN_BROWSER_COOKIE,
	hashCheckoutLoginBrowserSession,
} from '@/lib/checkout-login-browser-session'
import {
	createCheckoutLoginHandoffEnvelope,
	hashCheckoutLoginHandoffNonce,
} from '@/lib/checkout-login-handoff'
import { checkoutLoginHandoffStore } from '@/lib/checkout-login-handoff-store'
import { quoteBeforeSignIn } from '@/lib/checkout-login-quote'
import { readShownTotal } from '@/lib/checkout-quoted-total'
import { couponTryRefused } from '@/lib/coupon-tries'
import { authorizeExclusiveCouponSelection } from '@/lib/exclusive-coupon-authorization'
import { loadOwnedPlaces } from '@/lib/owned-places'
import { getProduct } from '@/lib/product-data.server'
import {
	alreadyOwnPath,
	CHECKOUT_LINK_EXPIRED_PATH,
	CHECKOUT_UNAVAILABLE_PATH,
	duplicatePurchaseGuard,
	INVALID_QUANTITY_PATH,
	isRegionalCoupon,
	parseCheckoutQuantity,
	REGIONAL_TEAM_NOT_ALLOWED_PATH,
	requiresDuplicateActivePurchaseGuardrail,
} from '@/lib/purchase-guardrails'
import { getSubscriptionStatus } from '@/lib/subscriptions'
import { getProviders, getServerAuthSession } from '@/server/auth'

import { AUTHORITATIVE_PPP_OFFER_ID } from '@coursebuilder/commerce/authoritative-price'
import { CheckoutParamsSchema } from '@coursebuilder/commerce/stripe-checkout'

export const dynamic = 'force-dynamic'

/**
 * This page is used to verify that the user is logged in and has an active subscription.
 * It is used to redirect the user to the login page if they are not logged in.
 * It is also used to redirect the user to the checkout page if they are logged in and have an active subscription.
 * @param param0
 * @returns
 */
export default async function VerifyLoginPage({
	searchParams,
}: {
	searchParams: Promise<ParsedUrlQuery>
}) {
	const headersList = await headers()
	const rawSearchParams = await searchParams
	const { checkoutUrl, ...checkoutParams } = rawSearchParams
	const { session, ability } = await getServerAuthSession()
	const user = session?.user
	const providers = getProviders()
	const product = await getProduct(checkoutParams.productId as string)

	let callbackUrl = `${env.COURSEBUILDER_URL}/subscribe/logged-in`

	// Same strict rule and destination as protectCommerceRequest.
	const rawQuantity = checkoutParams.quantity
	const checkoutQuantity = parseCheckoutQuantity(
		Array.isArray(rawQuantity) ? rawQuantity.join(',') : rawQuantity,
	)
	if (checkoutQuantity === null) {
		return redirect(INVALID_QUANTITY_PATH)
	}

	const parsedCheckoutParams = CheckoutParamsSchema.safeParse(checkoutParams)

	if (!parsedCheckoutParams.success) {
		return redirect('/login')
	}

	// A refused coupon is read by nothing here. Sign-in still carries it on.
	const usedCouponId = (await couponTryRefused(
		parsedCheckoutParams.data.usedCouponId,
	))
		? undefined
		: parsedCheckoutParams.data.usedCouponId
	const couponAuthorization = await authorizeExclusiveCouponSelection({
		adapter: courseBuilderAdapter,
		verifiedUserId: user?.id,
		productId: parsedCheckoutParams.data.productId,
		quantity: checkoutQuantity,
		team: parsedCheckoutParams.data.bulk,
		requestedMerchantCouponId: parsedCheckoutParams.data.couponId,
		requestedSiteCouponId: usedCouponId,
	})
	const regionalCouponApplied = isRegionalCoupon({
		couponId: parsedCheckoutParams.data.couponId,
		requestedPPP: couponAuthorization.requestedPPP,
	})

	const ownedPlaces =
		user &&
		product &&
		requiresDuplicateActivePurchaseGuardrail(product.type)
			? await loadOwnedPlaces(user.id, product.id)
			: []
	const duplicateDecision = duplicatePurchaseGuard({
		productType: product?.type,
		quantity: checkoutQuantity,
		team: parsedCheckoutParams.data.bulk,
		existing: ownedPlaces,
		regionalCouponApplied,
		upgradeFromPurchaseId: parsedCheckoutParams.data.upgradeFromPurchaseId,
	})
	// Regional pricing is single-seat only. Refuse, never silently drop the
	// coupon: that would change the price without the buyer seeing it.
	if (duplicateDecision === 'regional-team-not-allowed') {
		return redirect(REGIONAL_TEAM_NOT_ALLOWED_PATH)
	}
	if (duplicateDecision === 'already-own') {
		return redirect(alreadyOwnPath(parsedCheckoutParams.data.productId))
	}

	if (requiresDuplicateActivePurchaseGuardrail(product?.type)) {
		if (user && product) {
			if (typeof checkoutUrl !== 'string' || !checkoutUrl) {
				return redirect(CHECKOUT_LINK_EXPIRED_PATH)
			}
			return redirect(safeCheckoutUrl(checkoutUrl))
		}
	}

	if (product?.type === 'membership') {
		if (user) {
			const { hasActiveSubscription } = await getSubscriptionStatus(user?.id)

			if (!hasActiveSubscription) {
				if (typeof checkoutUrl !== 'string' || !checkoutUrl) {
					return redirect(CHECKOUT_LINK_EXPIRED_PATH)
				}
				return redirect(safeCheckoutUrl(checkoutUrl))
			} else {
				return redirect(`/subscribe/already-subscribed`)
			}
		}
	}

	/**
	 * Validates that checkoutUrl is a Stripe checkout URL to prevent open redirect.
	 * A checkout that could not start carries our own error page instead.
	 */
	function safeCheckoutUrl(url: string): string {
		if (url === `${env.COURSEBUILDER_URL}${CHECKOUT_UNAVAILABLE_PATH}`) {
			return CHECKOUT_UNAVAILABLE_PATH
		}
		try {
			const parsed = new URL(url)
			if (parsed.hostname === 'checkout.stripe.com') return url
		} catch {
			// not a valid absolute URL
		}
		return CHECKOUT_LINK_EXPIRED_PATH
	}

	const cookieStore = await cookies()
	const browserSession = cookieStore.get(
		CHECKOUT_LOGIN_BROWSER_COOKIE,
	)?.value
	if (!browserSession) {
		const returnParams = new URLSearchParams()
		for (const [key, value] of Object.entries(rawSearchParams)) {
			if (Array.isArray(value)) {
				for (const item of value) returnParams.append(key, item)
			} else if (value !== undefined) {
				returnParams.set(key, value)
			}
		}
		const returnTo = `/subscribe/verify-login?${returnParams.toString()}`
		return redirect(
			`/subscribe/verify-login/browser-session?returnTo=${encodeURIComponent(returnTo)}`,
		)
	}

	if (!env.NEXTAUTH_SECRET) {
		return redirect(CHECKOUT_UNAVAILABLE_PATH)
	}

	const rawTrustedCountry =
		headersList.get('x-vercel-ip-country') ||
		process.env.DEFAULT_COUNTRY ||
		'US'
	const normalizedTrustedCountry = rawTrustedCountry.toUpperCase()
	const trustedCountry = /^[A-Z]{2}$/.test(normalizedTrustedCountry)
		? normalizedTrustedCountry
		: 'US'
	// An authoritative product's PPP selection is the offer id the hook
	// published; the hook re-checks eligibility from the trusted country.
	const pppSelected = AUTHORITATIVE_PRODUCT_IDS.has(
		parsedCheckoutParams.data.productId,
	)
		? parsedCheckoutParams.data.couponId === AUTHORITATIVE_PPP_OFFER_ID
		: couponAuthorization.requestedPPP === true
	const now = new Date()
	const checkoutHandoff = createCheckoutLoginHandoffEnvelope({
		secret: env.NEXTAUTH_SECRET,
		country: trustedCountry,
		pppSelected,
		productId: parsedCheckoutParams.data.productId,
		quantity: checkoutQuantity,
		// What their page showed, or else what we would show them now.
		quotedTotalCents:
			readShownTotal(checkoutParams.shownTotalCents) ||
			(user
				? undefined
				: await quoteBeforeSignIn({
						productId: parsedCheckoutParams.data.productId,
						quantity: checkoutQuantity,
						country: trustedCountry,
						couponId: parsedCheckoutParams.data.couponId,
						usedCouponId,
						upgradeFromPurchaseId:
							parsedCheckoutParams.data.upgradeFromPurchaseId,
					})),
		now,
	})
	await checkoutLoginHandoffStore.issue({
		nonceHash: hashCheckoutLoginHandoffNonce(
			checkoutHandoff.payload.nonce,
		),
		browserSessionHash: hashCheckoutLoginBrowserSession(browserSession),
		payload: checkoutHandoff.payload,
		boundUserId: user?.id,
		now,
	})
	const signedCheckoutParams = {
		...parsedCheckoutParams.data,
		country: trustedCountry,
		checkoutHandoff: checkoutHandoff.token,
	}
	const checkoutSearchParams = new URLSearchParams(
		Object.entries(signedCheckoutParams).flatMap(([key, value]) => {
			if (value === undefined || value === null) return []
			return [[key, String(value)]]
		}),
	)

	// The same for any purchase named, so it says nothing about whose it is.
	const words = parsedCheckoutParams.data.upgradeFromPurchaseId
		? {
				title: 'Log in to get your upgrade price',
				subtitle: 'Use the email you bought with.',
			}
		: {
				title: 'Log in to join',
				subtitle:
					'We’ll create an account for you if you don’t already have one.',
			}

	return (
		<LayoutClient
			withFooter={false}
			withNavigation={false}
			withContainer={false}
		>
			<Login
				image={
					<Logo className="text-muted-foreground mx-auto mb-5 flex w-full items-center justify-center opacity-90" />
				}
				{...words}
				providers={providers}
				callbackUrl={`${callbackUrl}?${checkoutSearchParams.toString()}`}
			/>
		</LayoutClient>
	)
}
