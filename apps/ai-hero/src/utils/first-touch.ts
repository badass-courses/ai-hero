'use client'

import {
	encodeGA4Identity,
	ga4SessionCookieName,
	parseGA4ClientId,
	parseGA4SessionId,
} from '@/utils/ga4-identity'

// ─── Types ───────────────────────────────────────────────────────────────────

export interface FirstTouchAttribution {
	utm_source?: string
	utm_medium?: string
	utm_campaign?: string
	utm_content?: string
	utm_term?: string
	referrer?: string
	landing_path?: string
	landing_variant?: string
	/** GA4 client id plus session id; see `encodeGA4Identity`. */
	ga_client_id?: string
	click_ids?: {
		gclid?: string
		gbraid?: string
		wbraid?: string
		fbclid?: string
		li_fat_id?: string
		ttclid?: string
		twclid?: string
	}
	params?: Record<string, string>
	captured_at: string
	/** When this cookie expires, so a GA4 refresh doesn't extend it. */
	expires_at?: string
}

// ─── Config ──────────────────────────────────────────────────────────────────

const COOKIE_NAME = 'ft_attr'
const COOKIE_TTL_DAYS = 90

const GA4_HOLD_COOKIE = 'ga4_hold'
/**
 * How long a login checkout freezes the GA4 identity, in every tab. Must outlast
 * the login handoff (10 minutes, `HANDOFF_TTL_MS` in checkout-login-handoff.ts).
 */
export const GA4_HOLD_MS = 15 * 60 * 1000
const PAID_CLICK_ID_KEYS = [
	'gclid',
	'gbraid',
	'wbraid',
	'fbclid',
	'li_fat_id',
	'ttclid',
	'twclid',
] as const

// ─── Helpers ─────────────────────────────────────────────────────────────────

function setCookie(name: string, value: string, expires: Date): void {
	document.cookie = [
		`${name}=${encodeURIComponent(value)}`,
		`expires=${expires.toUTCString()}`,
		'path=/',
		'SameSite=Lax',
	].join('; ')
}

function getCookieValue(name: string): string | null {
	const match = document.cookie
		.split('; ')
		.find((row) => row.startsWith(`${name}=`))
	if (!match) return null
	return decodeURIComponent(match.split('=').slice(1).join('='))
}

function compactParams(params: URLSearchParams): Record<string, string> {
	// This object may travel through Stripe metadata inside attributionSnapshot.
	// Keep it tiny. Do not store the whole URL query string here.
	return Object.fromEntries(
		[...params.entries()]
			.filter(([key]) => key.length <= 80)
			.slice(0, 30)
			.map(([key, value]) => [key, value.slice(0, 150)]),
	)
}

/** Leaves out what Google isn't told either: the names are in `tidy-address.ts`. */
function tidied(attribution: FirstTouchAttribution): FirstTouchAttribution {
	const tidy = window.aihTidyAddress ?? ((address: string) => address)
	const { referrer, landing_path, params } = attribution
	return {
		...attribution,
		...(referrer && { referrer: tidy(referrer) }),
		...(landing_path && { landing_path: tidy(landing_path) }),
		...(params && {
			params: Object.fromEntries(
				new URLSearchParams(tidy(`/?${new URLSearchParams(params)}`).slice(2)),
			),
		}),
	}
}

function extractLandingVariant(pathname: string): string | undefined {
	const match = pathname.match(/^\/c\/([^/]+)\/([^/]+)\/?$/)
	if (!match) return undefined

	return `${match[1]}/${match[2]}`
}

function cookieExpiry(): Date {
	const expires = new Date()
	expires.setDate(expires.getDate() + COOKIE_TTL_DAYS)
	return expires
}

/**
 * Login checkout is the one checkout whose Stripe idempotency key outlives a
 * request: `checkoutLoginHandoffProviderIdempotencyKey` (checkout-login-handoff.ts),
 * passed to Stripe by `createLoggedInCheckoutSession`. Retrying a handoff reuses
 * the key, and Stripe refuses a reused key whose metadata changed, which is a
 * failed checkout. ft_attr feeds that metadata, so the GA4 identity must not
 * move while a handoff can still be retried.
 *
 * Only `/subscribe/verify-login` issues handoffs, so its first render starts the
 * hold. It is a cookie because a product page open in another tab shares ft_attr.
 */
function isGA4IdentityHeld(): boolean {
	if (window.location.pathname.startsWith('/subscribe/')) {
		setCookie(GA4_HOLD_COOKIE, '1', new Date(Date.now() + GA4_HOLD_MS))
		return true
	}
	return getCookieValue(GA4_HOLD_COOKIE) !== null
}

function readGA4Identity(): string | undefined {
	const clientId = parseGA4ClientId(getCookieValue('_ga'))
	if (!clientId) return undefined

	const sessionCookie = ga4SessionCookieName(
		process.env.NEXT_PUBLIC_GOOGLE_ANALYTICS,
	)
	const sessionId = sessionCookie
		? parseGA4SessionId(getCookieValue(sessionCookie))
		: undefined
	return encodeGA4Identity({ clientId, sessionId })
}

// ─── Core ────────────────────────────────────────────────────────────────────

/**
 * Capture first-touch attribution on the user's initial visit.
 * Idempotent, writes only if the ft_attr cookie doesn't already exist.
 * Reads UTM params from URL, referrer, landing path, and GA4 cookies.
 * Stores as JSON in a 90-day first-party cookie.
 */
export function captureFirstTouch(): void {
	if (typeof document === 'undefined') return

	const existingRaw = getCookieValue(COOKIE_NAME)
	const params = new URLSearchParams(window.location.search)
	const allParams = compactParams(params)
	const hasPaidParams = [
		...PAID_CLICK_ID_KEYS,
		'utm_source',
		'utm_medium',
		'utm_campaign',
	].some((key) => params.has(key))

	// Keep first touch stable, but let explicit paid-test or paid-click visits repair
	// older cookies that predate the richer attribution payload.
	if (existingRaw && !hasPaidParams) return tidyStoredFirstTouch()

	let existingAttribution: FirstTouchAttribution | null = null
	if (existingRaw) {
		try {
			existingAttribution = JSON.parse(existingRaw) as FirstTouchAttribution
		} catch {
			existingAttribution = null
		}
	}

	const attribution: FirstTouchAttribution = {
		...existingAttribution,
		captured_at: existingAttribution?.captured_at ?? new Date().toISOString(),
	}

	const utmSource = params.get('utm_source')
	if (utmSource) attribution.utm_source = utmSource

	const utmMedium = params.get('utm_medium')
	if (utmMedium) attribution.utm_medium = utmMedium

	const utmCampaign = params.get('utm_campaign')
	if (utmCampaign) attribution.utm_campaign = utmCampaign

	const utmContent = params.get('utm_content')
	if (utmContent) attribution.utm_content = utmContent

	const utmTerm = params.get('utm_term')
	if (utmTerm) attribution.utm_term = utmTerm

	const clickIds = Object.fromEntries(
		PAID_CLICK_ID_KEYS.flatMap((key) => {
			const value = params.get(key)
			return value ? [[key, value]] : []
		}),
	) as FirstTouchAttribution['click_ids']

	if (clickIds && Object.keys(clickIds).length > 0) {
		attribution.click_ids = {
			...attribution.click_ids,
			...clickIds,
		}
	}

	if (Object.keys(allParams).length > 0) {
		attribution.params = {
			...attribution.params,
			...allParams,
		}
	}

	if (document.referrer) {
		attribution.referrer = document.referrer
	}

	attribution.landing_path = window.location.pathname

	const landingVariant = extractLandingVariant(window.location.pathname)
	if (landingVariant) {
		attribution.landing_variant = landingVariant
	} else {
		delete attribution.landing_variant
	}

	const gaIdentity = isGA4IdentityHeld() ? undefined : readGA4Identity()
	if (gaIdentity) attribution.ga_client_id = gaIdentity

	const expires = cookieExpiry()
	attribution.expires_at = expires.toISOString()
	setCookie(COOKIE_NAME, JSON.stringify(tidied(attribution)), expires)
}

/** Cookies written before the names above were left out. */
function tidyStoredFirstTouch(): void {
	const stored = readFirstTouch()
	if (!stored || isGA4IdentityHeld()) return
	const clean = tidied(stored)
	if (JSON.stringify(clean) !== JSON.stringify(stored)) rewriteFirstTouch(clean)
}

/** Changes the cookie without making it last longer. */
function rewriteFirstTouch(attribution: FirstTouchAttribution): void {
	// Cookies written before `expires_at` existed get one fresh term.
	const recorded = new Date(attribution.expires_at ?? '')
	const expires = Number.isNaN(recorded.getTime()) ? cookieExpiry() : recorded
	setCookie(
		COOKIE_NAME,
		JSON.stringify({ ...attribution, expires_at: expires.toISOString() }),
		expires,
	)
}

/**
 * Keep the GA4 identity in ft_attr current without touching first-touch data.
 *
 * GA4 joins a purchase to a session only within 24 hours of the session's
 * start, so the first visit's session is no use to a later purchase. And on a
 * first visit gtag sets its cookies after `captureFirstTouch` has run.
 */
export function refreshGA4Identity(): void {
	if (typeof document === 'undefined') return
	if (isGA4IdentityHeld()) return

	const gaIdentity = readGA4Identity()
	const attribution = readFirstTouch()
	if (!gaIdentity || !attribution) return
	if (attribution.ga_client_id === gaIdentity) return

	rewriteFirstTouch({ ...attribution, ga_client_id: gaIdentity })
}

/**
 * Read and parse the first-touch attribution cookie.
 * Returns null if not yet captured or if the cookie is malformed.
 */
export function readFirstTouch(): FirstTouchAttribution | null {
	if (typeof document === 'undefined') return null

	const raw = getCookieValue(COOKIE_NAME)
	if (!raw) return null

	try {
		return JSON.parse(raw) as FirstTouchAttribution
	} catch {
		return null
	}
}
