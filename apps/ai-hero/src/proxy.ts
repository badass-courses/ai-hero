import {
	NextResponse,
	type NextFetchEvent,
	type NextRequest,
} from 'next/server'
import { hasRole } from './ability/has-role'
import { invoiceLinkResponse } from './lib/invoice-link-http'
import {
	COMP_COOKIE,
	compDeliveryRedirect,
	parseCompCookie,
	protectCompPageResponse,
} from './lib/coupon-batches/browser-claim'
import {
	EARLY_BIRD_CODE_COOKIE,
	EARLY_BIRD_CODE_COOKIE_MAX_AGE_SECONDS,
	earlyBirdCouponId,
} from './lib/c5-pricing/early-bird-code'
import { GIFT_COOKIE } from './lib/c5-pricing/gift-cookie'
import {
	normalizeCountry,
	trustedCountryFromHeaders,
} from './lib/c5-pricing/trusted-country'

import {
	AI_CODING_COHORT_SLUG,
	getCampaignLanding,
} from './lib/campaign-landings'
import { auth } from './server/auth'
import { runInProxyAuthContext } from './server/proxy-auth-context'
import { log } from './server/logger'
import {
	determineOrgAccess,
	type OrganizationRole,
} from './utils/determine-org-access'

type Role = {
	id: string
	organizationId: string | null
	name: string
	description: string | null
	active: boolean
	createdAt: string
	updatedAt: string
	deletedAt: string | null
}

type ReqUser = {
	id: string
	name: string
	role: string
	email: string
	fields: Record<string, any>
	emailVerified: '2025-08-13T21:03:33.891Z'
	image: null
	createdAt: '2025-04-29T22:11:12.094Z'
	roles: Role[]
	organizationRoles: OrganizationRole[]
	entitlements: []
}

// Static Route Handlers (`dynamic = 'force-static'`) only export GET, so Next
// synthesizes a 204 OPTIONS response that its static response handling then
// rebuilds with an empty body, which Undici rejects (vercel/next.js#49005).
// Answering OPTIONS here keeps GET statically cached.
const STATIC_ROUTE_HANDLER_PATH =
	/^\/(?:rss\.xml|skills\/rss\.xml|sitemap\.md|llms\.txt|md(?:\/.*)?|.+\.md)$/

export function isStaticRouteHandlerPath(pathname: string) {
	return STATIC_ROUTE_HANDLER_PATH.test(pathname)
}

export function staticRouteHandlerOptionsResponse() {
	return new NextResponse(null, {
		status: 200,
		headers: { Allow: 'GET, HEAD, OPTIONS' },
	})
}

const COOKIE_OPTIONS = {
	httpOnly: true,
	secure: process.env.NODE_ENV === 'production',
	sameSite: 'lax' as const,
	maxAge: 60 * 60 * 24 * 90,
	path: '/',
} as const

const COHORT_PAGE_PATH = /^\/cohorts\/([^/]+)\/?$/
// Slugs redirected by next.config.mjs to canonical cohort paths. Proxy runs
// before config redirects, so rewriting these would bypass the redirect.
const COHORT_REDIRECT_SLUGS = new Set([
	'cohort-005-xdy1m',
	'software-factories-for-real-engineers',
	'build-your-own-ai-personal-assistant-in-type-script',
])
const COHORT_LIVE_QUERY_KEYS = [
	'via',
	'allowPurchase',
	'code',
	'coupon',
	'claim',
] as const
const INTERNAL_COHORT_LIVE_HEADER = 'x-cohort-live-internal'
const INTERNAL_COHORT_LIVE_TOKEN = crypto.randomUUID()

export function cohortPageSlug(pathname: string): string | null {
	const match = COHORT_PAGE_PATH.exec(pathname)
	const slug = match?.[1]
	if (!slug || slug === 'new' || slug.endsWith('.md')) return null
	if (COHORT_REDIRECT_SLUGS.has(slug.toLowerCase())) return null
	return slug
}

function isMarkdownAcceptHeader(accept: string | null): boolean {
	if (!accept) return false
	const hasMarkdownOrPlain =
		accept.includes('text/markdown') || accept.includes('text/plain')
	return hasMarkdownOrPlain && !accept.includes('text/html')
}

function buildRewriteUrl(req: NextRequest, targetPathname: string): URL {
	const requestHost = req.headers.get('host') ?? req.nextUrl.host
	const forwardedProtocol = req.headers
		.get('x-forwarded-proto')
		?.split(',')[0]
		?.trim()
	const requestProtocol = forwardedProtocol
		? `${forwardedProtocol.replace(/:$/, '')}:`
		: requestHost.includes('localhost') || requestHost.startsWith('127.')
			? 'http:'
			: req.nextUrl.protocol
	const rewriteUrl = new URL(
		req.nextUrl.pathname + req.nextUrl.search,
		`${requestProtocol}//${requestHost}`,
	)
	rewriteUrl.pathname = targetPathname
	return rewriteUrl
}

/**
 * Signed-out cohort requests without gift, comp, coupon, or purchase-override
 * state hit the static ISR `/cohorts/[slug]` shell directly. Only requests that
 * need server-resolved personalization or dynamic OG metadata rewrite to
 * `/_cohort-live/[slug]`.
 */
export function needsLiveCohortRender(req: NextRequest): boolean {
	const slug = cohortPageSlug(req.nextUrl.pathname)
	if (!slug) return false
	if (isMarkdownAcceptHeader(req.headers.get('accept'))) return false

	for (const key of COHORT_LIVE_QUERY_KEYS) {
		if (req.nextUrl.searchParams.has(key)) return true
	}

	if (req.cookies.has(GIFT_COOKIE)) return true
	if (req.cookies.has(EARLY_BIRD_CODE_COOKIE)) return true

	const comp = parseCompCookie(req.cookies.get(COMP_COOKIE)?.value)
	if (comp?.path.toLowerCase() === `/cohorts/${slug.toLowerCase()}`) {
		return true
	}

	const defaultCountry = normalizeCountry(process.env.DEFAULT_COUNTRY) ?? 'US'
	if (trustedCountryFromHeaders(req.headers) !== defaultCountry) {
		return true
	}

	return false
}

function rewriteToLiveCohort(
	req: NextRequest,
	slug: string,
	organizationId?: string,
): NextResponse {
	const rewriteUrl = req.nextUrl.clone()
	rewriteUrl.pathname = `/_cohort-live/${slug}`
	const requestHeaders = new Headers(req.headers)
	requestHeaders.set(INTERNAL_COHORT_LIVE_HEADER, INTERNAL_COHORT_LIVE_TOKEN)
	if (organizationId) {
		requestHeaders.set('x-organization-id', organizationId)
	}
	return NextResponse.rewrite(rewriteUrl, {
		request: { headers: requestHeaders },
	})
}

// These branches never read the session. Answering them before `auth()` skips
// the database session lookup, which is a remote round trip for every
// request that carries a session cookie.
// Skipping `auth()` here is intentional: these paths also skip Auth.js session
// refresh (expiry extension) and the session callback's side effects, not only
// the database read. The access branches are unchanged.
function respondWithoutSession(req: NextRequest): NextResponse | undefined {
	const pathname = req.nextUrl.pathname

	// `/_cohort-live/<slug>` is an internal rewrite target for dynamic cohort
	// views. External requests arriving at proxy with that pathname are
	// permanently redirected to the canonical `/cohorts/<slug>` URL so it can
	// never be indexed or used directly as a duplicate route.
	//
	// Under `next start --hostname 127.0.0.1`, Next's NextURL normalizes
	// `127.0.0.1` to `localhost` while `initUrl` keeps `127.0.0.1`, causing
	// Next's router-server to treat even a same-server rewrite as external and
	// proxy it back through loopback into proxy a second time. Allow only a
	// loopback pass carrying this process's unguessable internal token, strip
	// the header, and preserve comp privacy headers.
	const directCohortLiveMatch = pathname.match(/^\/_cohort-live(?:\/(.+?))?\/?$/)
	if (directCohortLiveMatch) {
		const slug = directCohortLiveMatch[1]
		if (
			slug &&
			!slug.includes('/') &&
			req.headers.get(INTERNAL_COHORT_LIVE_HEADER) ===
				INTERNAL_COHORT_LIVE_TOKEN
		) {
			const requestHeaders = new Headers(req.headers)
			requestHeaders.delete(INTERNAL_COHORT_LIVE_HEADER)
			const response = NextResponse.next({
				request: { headers: requestHeaders },
			})
			const comp = parseCompCookie(req.cookies.get(COMP_COOKIE)?.value)
			if (comp?.path.toLowerCase() === `/cohorts/${slug.toLowerCase()}`) {
				response.headers.set('Cache-Control', 'private, no-store')
				response.headers.set('Referrer-Policy', 'no-referrer')
			}
			return response
		}
		const targetPath = slug ? `/cohorts/${slug}` : '/cohorts'
		return NextResponse.redirect(buildRewriteUrl(req, targetPath), 308)
	}

	if (isStaticRouteHandlerPath(pathname)) {
		return req.method === 'OPTIONS'
			? staticRouteHandlerOptionsResponse()
			: NextResponse.next()
	}

	// Next decodes dynamic route parameters before invoking the post page.
	// Match only encoded single segments so ordinary posts stay off the proxy.
	if (/^\/[^/]*%[^/]*\/?$/.test(pathname)) {
		try {
			decodeURIComponent(pathname)
		} catch {
			return new NextResponse(null, { status: 400 })
		}
		return NextResponse.next()
	}

	const campaignLandingMatch = pathname.match(/^\/c\/([^/]+)\/([^/]+)\/?$/)

	if (campaignLandingMatch) {
		const campaignSlug = campaignLandingMatch[1]
		const variantSlug = campaignLandingMatch[2]
		const requestHost = req.headers.get('host') ?? req.nextUrl.host
		const requestProtocol = requestHost.includes('localhost')
			? 'http:'
			: req.nextUrl.protocol
		const requestOrigin = `${requestProtocol}//${requestHost}`
		const rewriteUrl = new URL(
			req.nextUrl.pathname + req.nextUrl.search,
			requestOrigin,
		)

		if (!campaignSlug || !variantSlug) {
			rewriteUrl.pathname = `/cohorts/${AI_CODING_COHORT_SLUG}`
			return NextResponse.rewrite(rewriteUrl)
		}

		const landing = getCampaignLanding(campaignSlug, variantSlug)

		if (!landing) {
			void log.warn('campaign_landing.fallback_rewrite', {
				campaignSlug,
				variantSlug,
				pathname,
				search: req.nextUrl.search,
				fallbackPath: `/cohorts/${AI_CODING_COHORT_SLUG}`,
			})
		}

		rewriteUrl.pathname = landing
			? `/_campaign/${campaignSlug}/${variantSlug}`
			: `/cohorts/${AI_CODING_COHORT_SLUG}`

		return NextResponse.rewrite(rewriteUrl)
	}

	if (
		pathname === '/' &&
		(req.nextUrl.searchParams.has('code') ||
			req.nextUrl.searchParams.has('coupon'))
	) {
		const requestHost = req.headers.get('host') ?? req.nextUrl.host
		const forwardedProtocol = req.headers
			.get('x-forwarded-proto')
			?.split(',')[0]
			?.trim()
		const requestProtocol = forwardedProtocol
			? `${forwardedProtocol.replace(/:$/, '')}:`
			: requestHost.includes('localhost') || requestHost.startsWith('127.')
				? 'http:'
				: req.nextUrl.protocol
		const rewriteUrl = new URL(
			req.nextUrl.pathname + req.nextUrl.search,
			`${requestProtocol}//${requestHost}`,
		)
		rewriteUrl.pathname = '/home-coupon'
		return NextResponse.rewrite(rewriteUrl)
	}
}

const authedProxy = auth(async function middleware(req) {
	const user = req.auth?.user as ReqUser | undefined
	const pathname = req.nextUrl.pathname

	const isAdmin = hasRole({ user, role: 'admin' })
	const canViewAnalytics =
		isAdmin || hasRole({ user, role: 'analytics_viewer' })

	if (pathname === '/admin') {
		const headers = { 'Cache-Control': 'private, no-store' }
		if (isAdmin) {
			return NextResponse.redirect(new URL('/admin/dashboard', req.url), {
				headers,
			})
		}
		// Analytics is the only admin section open to non-admins. Its subtree
		// also runs the existing organization gate below.
		if (user && canViewAnalytics) {
			const { action } = determineOrgAccess(
				user.organizationRoles,
				req.cookies.get('organizationId')?.value,
			)
			if (action !== 'REDIRECT_TO_ORG_LIST') {
				return NextResponse.redirect(new URL('/admin/analytics', req.url), {
					headers,
				})
			}
			// A viewer with an active org role can select it even if the gate
			// could not choose a default. Do not send viewers with no such role.
			if (
				user.organizationRoles.some(
					({ active, organizationId }) => active && organizationId,
				)
			) {
				return NextResponse.redirect(new URL('/organization-list', req.url), {
					headers,
				})
			}
		}
		return NextResponse.rewrite(new URL('/not-found', req.url), { headers })
	}

	if (pathname.startsWith('/admin/')) {
		// Analytics routes: allow admin OR analytics_viewer
		if (
			pathname === '/admin/analytics' ||
			pathname.startsWith('/admin/analytics/')
		) {
			if (!canViewAnalytics) {
				return NextResponse.rewrite(new URL('/not-found', req.url))
			}
		} else if (!isAdmin) {
			return NextResponse.rewrite(new URL('/not-found', req.url))
		}
	}
	// Exchange bearer links before HTML/analytics, and leave invoice billing
	// authorization to the page instead of the organization-routing policy.
	const invoiceMatch = /^\/invoices\/([^/]+)\/?$/.exec(pathname)
	if (invoiceMatch?.[1]) {
		let chargeId: string
		try {
			chargeId = decodeURIComponent(invoiceMatch[1])
		} catch {
			return new NextResponse(null, {
				status: 404,
				headers: {
					'Referrer-Policy': 'no-referrer',
					'Cache-Control': 'private, no-store',
				},
			})
		}
		return invoiceLinkResponse(req, chargeId)
	}
	if (!user) {
		const slug = cohortPageSlug(pathname)
		if (slug && needsLiveCohortRender(req)) {
			return rewriteToLiveCohort(req, slug)
		}
		return NextResponse.next()
	}

	const currentOrgId = req.cookies.get('organizationId')?.value
	const result = determineOrgAccess(user.organizationRoles, currentOrgId)

	if (result.action === 'REDIRECT_TO_ORG_LIST') {
		// A buyer without an organization role must be able to reach this page.
		// Redirecting it to itself traps them in ERR_TOO_MANY_REDIRECTS.
		if (pathname === '/organization-list') return NextResponse.next()
		return NextResponse.redirect(new URL('/organization-list', req.url))
	}

	const cohortSlug = !isMarkdownAcceptHeader(req.headers.get('accept'))
		? cohortPageSlug(pathname)
		: null
	const response = cohortSlug
		? rewriteToLiveCohort(req, cohortSlug, result.organizationId)
		: NextResponse.next()

	if (result.action === 'SET_OWNER_ORG' && result.organizationId) {
		response.cookies.set(
			'organizationId',
			result.organizationId,
			COOKIE_OPTIONS,
		)
		response.headers.set('x-organization-id', result.organizationId)
		return response
	}

	if (result.organizationId) {
		response.headers.set('x-organization-id', result.organizationId)
	}

	return response
})

// Auth.js `SessionStore` treats every cookie whose name starts with the session
// cookie name as part of the session (any suffix), so match the same way.
// Erring toward running `auth()` is the safe direction.
export const SESSION_COOKIE_PREFIXES = [
	'authjs.session-token',
	'__Secure-authjs.session-token',
]

export function hasSessionCookie(req: NextRequest) {
	return req.cookies
		.getAll()
		.some(({ name }) =>
			SESSION_COOKIE_PREFIXES.some((prefix) => name.startsWith(prefix)),
		)
}

// Everything after the admin and invoice branches returns `next()` when there
// is no user, and a request without a session cookie cannot have one. Skip the
// session lookup for those requests; admin and invoices still run in full.
// With no session cookie Auth.js already returns before any database, refresh
// or callback work, so this only saves the `auth()` wrapper overhead.
function isAnonymousPassThrough(req: NextRequest) {
	const pathname = req.nextUrl.pathname
	if (pathname === '/admin' || pathname.startsWith('/admin/')) return false
	if (pathname.startsWith('/invoices/')) return false
	return !hasSessionCookie(req)
}

const C5_COHORT_PATH = /^\/cohorts\/[^/]*xdy1m\/?$/

/**
 * The Cohort 005 page opened with `?coupon=<id>` remembers that id for the
 * pricing hook, which reads checkout and display without the URL. The cookie
 * holds only the id; pricing validates the coupon row fresh every time.
 */
export function earlyBirdCodeFromRequest(req: NextRequest) {
	if (!C5_COHORT_PATH.test(req.nextUrl.pathname)) return null
	return earlyBirdCouponId(req.nextUrl.searchParams.get('coupon'))
}

export function rememberEarlyBirdCode<T extends Response>(
	req: NextRequest,
	response: T,
): T {
	const couponId = earlyBirdCodeFromRequest(req)
	if (!couponId) return response
	// Auth.js hands back its own Response for signed-in visitors, not always a
	// NextResponse, so write the header itself. The id is already validated.
	const cookie = [
		`${EARLY_BIRD_CODE_COOKIE}=${couponId}`,
		'Path=/',
		`Max-Age=${EARLY_BIRD_CODE_COOKIE_MAX_AGE_SECONDS}`,
		'HttpOnly',
		'SameSite=Lax',
		...(process.env.NODE_ENV === 'production' ? ['Secure'] : []),
	].join('; ')
	try {
		response.headers.append('set-cookie', cookie)
		return response
	} catch {
		// Immutable headers (a fetched or redirect Response): copy once.
		const copy = new Response(response.body, response)
		copy.headers.append('set-cookie', cookie)
		return copy as unknown as T
	}
}

export default async function proxy(req: NextRequest, event: NextFetchEvent) {
	const delivery = compDeliveryRedirect(req)
	if (delivery) return delivery
	const early = respondWithoutSession(req)
	if (early) return protectCompPageResponse(req, early)
	if (isAnonymousPassThrough(req)) {
		const slug = cohortPageSlug(req.nextUrl.pathname)
		const baseResponse =
			slug && needsLiveCohortRender(req)
				? rewriteToLiveCohort(req, slug)
				: NextResponse.next()
		return protectCompPageResponse(
			req,
			rememberEarlyBirdCode(req, baseResponse),
		)
	}
	// `auth()` types its context as a route-handler context; middleware passes a
	// NextFetchEvent, so the casts are required by Next's types. The context
	// defers an expired Discord token refresh until after the response.
	const response = await runInProxyAuthContext(() =>
		authedProxy(req as never, event as never),
	)
	return response instanceof Response
		? protectCompPageResponse(req, rememberEarlyBirdCode(req, response))
		: response
}

export const config = {
	matcher: [
		{ source: '/', has: [{ type: 'query', key: 'code' }] },
		{ source: '/', has: [{ type: 'query', key: 'coupon' }] },
		'/admin',
		'/admin/:path*',
		'/c/:path*',
		'/subscribe/:path*',
		'/products/:path*',
		'/organization-list',
		'/settings/:path*',
		'/cohorts/:path*',
		'/_cohort-live/:path*',
		'/events/:path*',
		'/invoices/:path*',
		'/team/:path*',
		'/profile/:path*',
		'/thanks/:path*',
		'/transfer/:path*',
		'/welcome/:path*',
		'/rss.xml',
		'/skills/rss.xml',
		'/sitemap.md',
		'/llms.txt',
		'/md/:path*',
		'/:path*.md',
		'/:post([^/]*%[^/]*)',
	],
}
