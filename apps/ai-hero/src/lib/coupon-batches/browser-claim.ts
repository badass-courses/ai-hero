import { NextResponse, type NextRequest } from 'next/server'
import { getCampaignLandingDestinationPath } from '@/lib/campaign-landings'
import { inSelectorNamespace } from './namespace'

export const COMP_COOKIE = 'aih-c5-comp'
export const COMP_REDEEM_COOKIE = 'aih-c5-comp-redeem'
export const COMP_REDEEM_PATH = '/api/coursebuilder/redeem/coupon'
const cohortPath = /^\/cohorts\/[a-z0-9-]+\/?$/i
const shortCohortPath = /^\/c\/([a-z0-9-]+)\/?$/i
const campaignPath = /^\/c\/([a-z0-9-]+)\/([a-z0-9-]+)\/?$/i
const selector = /^c5comp_[0-9a-f]{40}$/i
const privateHeaders = {
	'Cache-Control': 'private, no-store',
	'Referrer-Policy': 'no-referrer',
}
const normalizePath = (path: string) => path.replace(/\/$/, '').toLowerCase()
const browserCookieOptions = () => ({
	httpOnly: true,
	sameSite: 'lax' as const,
	secure: process.env.NODE_ENV === 'production',
})

export function parseCompCookie(value: string | undefined) {
	const [path, code, ...extra] = value?.split('~') ?? []
	return path &&
		code &&
		!extra.length &&
		cohortPath.test(path) &&
		selector.test(code)
		? { path: normalizePath(path), code }
		: null
}

function compCohortPath(path: string) {
	if (cohortPath.test(path)) return normalizePath(path)
	const shortSlug = path.match(shortCohortPath)?.[1]
	if (shortSlug) return normalizePath(`/cohorts/${shortSlug}`)
	const campaign = path.match(campaignPath)
	return campaign
		? normalizePath(getCampaignLandingDestinationPath(campaign[1]!, campaign[2]!))
		: null
}

export function compDeliveryRedirect(request: NextRequest) {
	if (request.method !== 'GET' && request.method !== 'HEAD') return
	const url = request.nextUrl.clone()
	const codes = url.searchParams.getAll('code')
	if (!codes.some(inSelectorNamespace)) return
	url.searchParams.delete('code')
	for (const [key, value] of [...url.searchParams]) {
		if (/c5comp_[0-9a-f]{40}/i.test(key + value)) url.searchParams.delete(key)
	}
	const requestPath = url.pathname
	const [first] = codes
	const code = codes.length === 1 && first && selector.test(first) ? first.toLowerCase() : null
	const path = process.env.AIH_COUPON_BATCH_ENABLED === 'true' && code
		? compCohortPath(requestPath)
		: null
	if (path) url.pathname = path

	const response = NextResponse.redirect(url, {
		status: 303,
		headers: privateHeaders,
	})
	if (cohortPath.test(requestPath) && codes.length > 1 && request.cookies.has(COMP_COOKIE))
		return clearCompCookies(response, requestPath)
	if (path && code) {
		const value = `${path}~${code}`
		const options = { ...browserCookieOptions(), maxAge: 3600 }
		response.cookies.set(COMP_COOKIE, value, { ...options, path })
		response.cookies.set(COMP_REDEEM_COOKIE, value, {
			...options,
			path: COMP_REDEEM_PATH,
		})
	}
	return response
}

export function clearCompCookies(response: Response, path: string) {
	const result = new NextResponse(response.body, response)
	const options = { ...browserCookieOptions(), maxAge: 0 }
	result.cookies.set(COMP_COOKIE, '', { ...options, path: normalizePath(path) })
	result.cookies.set(COMP_REDEEM_COOKIE, '', { ...options, path: COMP_REDEEM_PATH })
	return result
}

export function protectCompPageResponse<T extends Response>(
	request: NextRequest,
	response: T,
): T {
	const value = parseCompCookie(request.cookies.get(COMP_COOKIE)?.value)
	if (value?.path === normalizePath(request.nextUrl.pathname)) {
		for (const [key, header] of Object.entries(privateHeaders))
			response.headers.set(key, header)
	}
	return response
}
