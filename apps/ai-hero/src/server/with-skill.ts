import { NextResponse } from 'next/server'
import { redactCompBearer } from '@/lib/coupon-batches/telemetry'
import {
	createRequestContext,
	log,
	serializeError,
	withLogContext,
} from '@/server/logger'

export type SkillRequest = Request

type NextHandler<Args extends [SkillRequest, ...unknown[]]> = (
	...args: Args
) => Promise<Response> | Promise<NextResponse> | NextResponse | Response

type RequestTelemetry = {
	url: string
	pathWithQuery: string
	path: string
	method: string
	host: string | null
	forwardedHost: string | null
	deploymentUrl: string | null
	vercelEnv: string | null
	vercelId: string | null
	userAgent: string | null
	referer: string | null
	clientIp: string | null
	contentType: string | null
	contentLength: string | null
	queryString: string
	queryKeys: string[]
	queryParamCount: number
}

const SENSITIVE_QUERY_KEY_PATTERN =
	/(token|secret|password|signature|code|key|auth|jwt|credential|session|e-?mail(?:[-_]?address)?$)/i

// Only looked for inside a value: a return address repeats the page's coupon.
const COUPON_KEY_PATTERN = /^(coupon|claim|(used)?couponId)$/i

const REDACTED = '[REDACTED]'
const MAX_ADDRESS_DEPTH = 8

/**
 * A value can be an address with a query of its own, like `cancelUrl`, or like
 * `callbackUrl` with a `cancelUrl` in it. That query is cleaned by the same
 * rules. A value with nothing to hide comes back as it was.
 */
function redactAddress(value: string, depth: number): string {
	const queryAt = value.indexOf('?')
	if (queryAt < 0 && !/%(?:25)*3F/i.test(value)) return value
	if (depth > MAX_ADDRESS_DEPTH) return REDACTED

	if (queryAt < 0) {
		// Encoded once more than usual. `decodeURIComponent` throws on some text.
		const decoded = value.replace(/%([0-7][\da-f])/gi, (_, hex) =>
			String.fromCharCode(parseInt(hex, 16)),
		)
		const safe = redactAddress(decoded, depth + 1)
		return safe === decoded ? value : safe
	}

	const before = value.slice(0, queryAt)
	const isAddress = /^\s*(?:[a-z][a-z\d+.-]*:)?[\\/]/i.test(before)
	// A question in a search is not an address.
	if (!isAddress && /\s/.test(before.trim())) return value

	const query = new URLSearchParams(value.slice(queryAt))
	const safe = redactSearchParams(query, depth + 1).toString()
	return safe === query.toString() ? value : `${before}?${safe}`
}

function redactSearchParams(
	params: URLSearchParams,
	depth = 0,
): URLSearchParams {
	const isSensitive = (key: string) =>
		SENSITIVE_QUERY_KEY_PATTERN.test(key) ||
		(depth > 0 && COUPON_KEY_PATTERN.test(key))
	const safeEntries: [string, string][] = Array.from(params.entries()).map(
		([key, value]) => [
			redactCompBearer(key),
			isSensitive(key)
				? REDACTED
				: redactAddress(redactCompBearer(value), depth),
		],
	)
	return new URLSearchParams(safeEntries)
}

function redactUrl(raw: string | null): string | null {
	if (!raw) return raw
	try {
		const parsed = new URL(raw)
		const safe = redactSearchParams(parsed.searchParams).toString()
		return `${parsed.origin}${parsed.pathname}${safe ? `?${safe}` : ''}`
	} catch {
		return null
	}
}

function extractRequestTelemetry(req: Request): RequestTelemetry {
	const url = new URL(req.url)
	const queryEntries = Array.from(url.searchParams.entries())
	const safeSearchParams = redactSearchParams(url.searchParams)
	const safeQueryString = safeSearchParams.toString()
	const queryKeys = Array.from(new Set(safeSearchParams.keys())).sort()
	const pathWithQuery = `${url.pathname}${safeQueryString ? `?${safeQueryString}` : ''}`
	const envDeploymentUrl = process.env.VERCEL_URL
		? `https://${process.env.VERCEL_URL}`
		: null
	return {
		url: `${url.origin}${pathWithQuery}`,
		pathWithQuery,
		path: url.pathname,
		method: req.method,
		host: req.headers.get('host') || url.host,
		forwardedHost: req.headers.get('x-forwarded-host'),
		deploymentUrl:
			req.headers.get('x-vercel-deployment-url') || envDeploymentUrl,
		vercelEnv:
			req.headers.get('x-vercel-env') || process.env.VERCEL_ENV || null,
		vercelId: req.headers.get('x-vercel-id'),
		userAgent: req.headers.get('user-agent'),
		referer: redactUrl(req.headers.get('referer')),
		clientIp:
			req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip'),
		contentType: req.headers.get('content-type'),
		contentLength: req.headers.get('content-length'),
		queryString: safeQueryString ? `?${safeQueryString}` : '',
		queryKeys,
		queryParamCount: queryEntries.length,
	}
}

// Route families that skip `api.request.started`. Matched on the pathname
// with segment boundaries; see docs/observability/api-request-telemetry.md.
export function skipsStartedEvent(pathname: string): boolean {
	return (
		pathname === '/api/auth/session' ||
		pathname === '/api/auth/session/' ||
		pathname === '/api/trpc' ||
		pathname.startsWith('/api/trpc/')
	)
}

export const AGENT_CAPABILITY_LINK_HEADER =
	'</api>; rel="describedby", </api/capabilities>; rel="service-meta", </api/mcp>; rel="https://modelcontextprotocol.io/rel/server"'
export const AGENT_CAPABILITY_HINT_HEADER =
	'POST /api/mcp (Streamable HTTP MCP), GET /api/capabilities (Bearer aih_pat_* with analytics:read and/or content:read; see /api or /llms.txt)'

function attachAgentCapabilityHeaders<T extends Response>(
	req: Request,
	pathname: string,
	response: T,
): T {
	if (!response.ok) return response
	const auth = req.headers.get('authorization')?.trim()
	if (!auth || !/^bearer\s+\S+/i.test(auth)) return response
	if (
		pathname === '/api/mcp' ||
		pathname.startsWith('/api/mcp/') ||
		pathname === '/api/capabilities' ||
		pathname.startsWith('/api/capabilities/')
	) {
		return response
	}
	try {
		response.headers.append('Link', AGENT_CAPABILITY_LINK_HEADER)
		response.headers.set('X-AIHero-Capabilities', AGENT_CAPABILITY_HINT_HEADER)
		return response
	} catch {
		const headers = new Headers(response.headers)
		headers.append('Link', AGENT_CAPABILITY_LINK_HEADER)
		headers.set('X-AIHero-Capabilities', AGENT_CAPABILITY_HINT_HEADER)
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers,
		}) as T
	}
}

export function withSkill<Args extends [SkillRequest, ...unknown[]]>(
	params: NextHandler<Args>,
): NextHandler<Args> {
	return async (...args: Args) => {
		const req = args[0]
		const startedAt = Date.now()
		const context = createRequestContext(req)
		const request = extractRequestTelemetry(req)

		return withLogContext(context, async () => {
			if (!skipsStartedEvent(request.path)) {
				await log.info('api.request.started', {
					requestId: context.requestId,
					...request,
				})
			}

			try {
				const response = await params(...args)
				const durationMs = Date.now() - startedAt
				const status = response instanceof Response ? response.status : null
				const ok = response instanceof Response ? response.ok : null
				const statusCode = status

				await log.info('api.request.completed', {
					requestId: context.requestId,
					durationMs,
					status: statusCode,
					ok,
					...request,
				})

				if (statusCode !== null && statusCode >= 400) {
					const failurePayload = {
						requestId: context.requestId,
						durationMs,
						statusCode,
						ok,
						...request,
					}

					if (statusCode >= 500) {
						await log.error('api.request.failed_response', failurePayload)
					} else {
						await log.warn('api.request.failed_response', failurePayload)
					}
				}

				return response instanceof Response
					? attachAgentCapabilityHeaders(req, request.path, response)
					: response
			} catch (error) {
				const durationMs = Date.now() - startedAt
				await log.error('api.request.failed', {
					requestId: context.requestId,
					durationMs,
					...request,
					error: serializeError(error),
				})
				throw error
			}
		})
	}
}
