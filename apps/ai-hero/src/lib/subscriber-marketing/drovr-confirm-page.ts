import { z } from 'zod'

/**
 * The aihero.dev double opt-in confirm page is presentation only. drovr
 * owns the token, the confirmation, and the answer; this module reads
 * drovr's state for a token and posts the reader's button press back. It
 * never verifies or signs a token and holds no secret: the token is the
 * credential. Opening the page changes nothing; only the button's POST
 * confirms (mail scanners open every link).
 */

export const DrovrConfirmState = z.object({
	status: z.enum(['awaiting', 'confirmed', 'expired', 'suppressed']),
	formId: z.string().min(1),
	tenantId: z.string().min(1),
	// This flag only picks the copy. Never hide the button over it.
	resubscribe: z.literal(true).optional().catch(undefined),
})
export type DrovrConfirmState = z.infer<typeof DrovrConfirmState>

const ConfirmReply = z.object({
	status: z.enum(['confirmed', 'already-confirmed']),
})
const ResendReply = z.object({ status: z.literal('requested') })

export type ConfirmLookup =
	| { status: 'ok'; state: DrovrConfirmState }
	| { status: 'invalid-token' }
	| { status: 'unavailable'; reason: string }

/** What a Confirm or a resend press came to. */
export type ConfirmOutcome =
	| 'confirmed'
	| 'already-confirmed'
	| 'expired'
	| 'suppressed'
	| 'resent'
	| 'invalid-token'
	| 'unavailable'

type Fetcher = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>

export type DrovrConfirmClientConfig = {
	baseUrl: string | undefined
	fetch?: Fetcher
	timeoutMs?: number
}

/**
 * drovr's confirm token is `c1.<payload>.<mac>` (drovr apps/api confirm
 * token.ts, TOKEN_VERSION "c1"). It is not the unsubscribe token's `v1`
 * shape: reusing that check rejected every real confirm link before drovr
 * was asked.
 */
const CONFIRM_TOKEN_SHAPE = /^c1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const MAX_CONFIRM_TOKEN_LENGTH = 2048

export function isPlausibleConfirmToken(token: string | undefined) {
	return (
		typeof token === 'string' &&
		token.length <= MAX_CONFIRM_TOKEN_LENGTH &&
		CONFIRM_TOKEN_SHAPE.test(token)
	)
}

async function send(
	config: DrovrConfirmClientConfig,
	path: string,
	init: RequestInit,
): Promise<Response | { unavailable: string }> {
	if (!config.baseUrl) return { unavailable: 'drovr-api-not-configured' }
	// One retry, only when the connection itself failed, not on our own
	// timeout: connections from Vercel dropped before reaching drovr on
	// 2026-11-02. The confirm write is idempotent on its token, so a second
	// send is safe.
	for (let attempt = 0; attempt < 2; attempt++) {
		const controller = new AbortController()
		const timer = setTimeout(
			() => controller.abort(),
			config.timeoutMs ?? 8_000,
		)
		try {
			return await (config.fetch ?? fetch)(`${config.baseUrl}${path}`, {
				...init,
				cache: 'no-store',
				signal: controller.signal,
			})
		} catch {
			if (controller.signal.aborted) break
		} finally {
			clearTimeout(timer)
		}
		if (attempt === 0) await new Promise((r) => setTimeout(r, 300))
	}
	return { unavailable: 'drovr-unreachable' }
}

const jsonBody = async (response: Response) =>
	await response.json().catch(() => undefined)

/** `GET /confirm/state?t=<token>`: a read, no side effects. */
export async function readConfirmState(
	token: string | undefined,
	config: DrovrConfirmClientConfig,
): Promise<ConfirmLookup> {
	if (!token || !isPlausibleConfirmToken(token)) {
		return { status: 'invalid-token' }
	}
	const response = await send(
		config,
		`/confirm/state?t=${encodeURIComponent(token)}`,
		{ method: 'GET', headers: { accept: 'application/json' } },
	)
	if (!(response instanceof Response)) {
		return { status: 'unavailable', reason: response.unavailable }
	}
	// 400 invalid token; 404 a tenant or form with no confirm page. Either
	// way the link cannot be used as sent.
	if (response.status === 400 || response.status === 404) {
		return { status: 'invalid-token' }
	}
	if (response.status !== 200) {
		return { status: 'unavailable', reason: `drovr-${response.status}` }
	}
	const state = DrovrConfirmState.safeParse(await jsonBody(response))
	return state.success
		? { status: 'ok', state: state.data }
		: { status: 'unavailable', reason: 'drovr-bad-reply' }
}

/** `POST /confirm {token}`: the one mutation, behind the page's button. */
export async function submitConfirm(
	token: string | undefined,
	config: DrovrConfirmClientConfig,
): Promise<ConfirmOutcome> {
	if (!token || !isPlausibleConfirmToken(token)) return 'invalid-token'
	const response = await send(config, '/confirm', {
		method: 'POST',
		headers: { accept: 'application/json', 'content-type': 'application/json' },
		body: JSON.stringify({ token }),
	})
	if (!(response instanceof Response)) return 'unavailable'
	if (response.status === 410) return 'expired'
	if (response.status === 409) return 'suppressed'
	if (response.status === 400 || response.status === 404) return 'invalid-token'
	if (response.status !== 200) return 'unavailable'
	const reply = ConfirmReply.safeParse(await jsonBody(response))
	return reply.success ? reply.data.status : 'unavailable'
}

/** `POST /confirm/resend {token}`: asks drovr for a fresh confirmation email. */
export async function requestConfirmResend(
	token: string | undefined,
	config: DrovrConfirmClientConfig,
): Promise<ConfirmOutcome> {
	if (!token || !isPlausibleConfirmToken(token)) return 'invalid-token'
	const response = await send(config, '/confirm/resend', {
		method: 'POST',
		headers: { accept: 'application/json', 'content-type': 'application/json' },
		body: JSON.stringify({ token }),
	})
	if (!(response instanceof Response)) return 'unavailable'
	if (response.status === 400 || response.status === 404) return 'invalid-token'
	if (response.status !== 202) return 'unavailable'
	return ResendReply.safeParse(await jsonBody(response)).success
		? 'resent'
		: 'unavailable'
}

export type ConfirmPageView =
	| { kind: 'invalid' }
	| { kind: 'unavailable'; canRetry: boolean }
	| { kind: 'awaiting'; resubscribe?: true }
	| { kind: 'confirmed'; justConfirmed: boolean; resubscribe?: true }
	| { kind: 'expired'; resent: boolean }
	| { kind: 'suppressed' }

const OUTCOMES: ReadonlySet<string> = new Set<ConfirmOutcome>([
	'confirmed',
	'already-confirmed',
	'expired',
	'suppressed',
	'resent',
	'invalid-token',
	'unavailable',
])

/** The `result` a POST redirected back with; anything else is ignored. */
export function parseConfirmOutcome(
	value: string | undefined,
): ConfirmOutcome | undefined {
	return value && OUTCOMES.has(value) ? (value as ConfirmOutcome) : undefined
}

/**
 * What the page shows. The state comes from drovr's read; the redirect's
 * `result` only picks the words (a fetched `?result=confirmed` changes
 * nothing, since only the POST confirms).
 */
export function confirmPageView(
	lookup: ConfirmLookup,
	result?: ConfirmOutcome,
): ConfirmPageView {
	if (result === 'invalid-token' || lookup.status === 'invalid-token') {
		return { kind: 'invalid' }
	}
	if (lookup.status === 'unavailable') {
		return { kind: 'unavailable', canRetry: false }
	}
	// The state read covers the initial link, POST redirect and later visits.
	// Resubscription tells us nothing about lessons sent before drovr.
	const { resubscribe } = lookup.state
	switch (lookup.state.status) {
		case 'awaiting':
			return result === 'unavailable'
				? { kind: 'unavailable', canRetry: true }
				: { kind: 'awaiting', resubscribe }
		case 'confirmed':
			return {
				kind: 'confirmed',
				justConfirmed: result === 'confirmed',
				resubscribe,
			}
		case 'expired':
			return { kind: 'expired', resent: result === 'resent' }
		case 'suppressed':
			return { kind: 'suppressed' }
	}
}
