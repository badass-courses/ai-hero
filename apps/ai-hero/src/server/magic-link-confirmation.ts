import { createHmac, timingSafeEqual } from 'node:crypto'
import { parse, serialize } from 'cookie'
import { NextRequest } from 'next/server'
import { transferPathOf } from '@/lib/acceptance-link-view'
import type { SignInTries } from '@/lib/sign-in-tries'

const MAGIC_LINK_CALLBACK_PATH = '/api/auth/callback/postmark'
const MAGIC_LINK_CONFIRMATION_PATH = '/login/verify'
const MAGIC_LINK_CONFIRM_PATH = '/api/auth/magic-link/confirm'
const MAGIC_LINK_COOKIE_MAX_AGE_SECONDS = 5 * 60
const MAGIC_LINK_SIGNATURE_DOMAIN = 'aih-magic-link-confirmation:v1:'
const MAGIC_LINK_MAX_PAYLOAD_BYTES = 2600

export const MAGIC_LINK_COOKIE_NAME = '__Host-aih-magic-link-confirmation'

type AuthHandler<RequestType extends Request> = (
	request: RequestType,
) => Response | Promise<Response>

type Clock = number | (() => number)

type MagicLinkCookiePayload = {
	v: 1
	token: string
	email: string
	callbackUrl: string | null
	expiresAt: number
}

export type MagicLinkConfirmation = Pick<
	MagicLinkCookiePayload,
	'token' | 'email' | 'callbackUrl'
>

type MagicLinkOptions = {
	secret: string
	now?: Clock
	/** The site's own origin, the only absolute callback it may follow. */
	siteUrl?: string
	/** Counts the links this visitor's network was refused. */
	tries?: (request: Request) => SignInTries
}

type MagicLinkGetOptions = MagicLinkOptions & {
	/** The email this browser is already signed in as, if any. */
	signedInEmail?: () => Promise<string | null | undefined>
}

function getNow(clock: Clock | undefined) {
	return typeof clock === 'function' ? clock() : (clock ?? Date.now())
}

function signature(value: string, secret: string) {
	return createHmac('sha256', secret)
		.update(`${MAGIC_LINK_SIGNATURE_DOMAIN}${value}`)
		.digest('base64url')
}

function sealMagicLink(
	confirmation: MagicLinkConfirmation,
	secret: string,
	now: number,
) {
	const payload: MagicLinkCookiePayload = {
		v: 1,
		...confirmation,
		expiresAt: now + MAGIC_LINK_COOKIE_MAX_AGE_SECONDS * 1000,
	}
	const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
	return `${encoded}.${signature(encoded, secret)}`
}

const MAGIC_LINK_MAX_BODY_BYTES = 8192

/** Field bounds shared by the cookie payload and the POST body. */
function hasBoundedFields(payload: {
	token?: unknown
	email?: unknown
	callbackUrl?: unknown
}) {
	return (
		typeof payload.token === 'string' &&
		payload.token.length > 0 &&
		payload.token.length <= 2048 &&
		typeof payload.email === 'string' &&
		payload.email.length > 0 &&
		payload.email.length <= 320 &&
		(payload.callbackUrl === null ||
			(typeof payload.callbackUrl === 'string' &&
				payload.callbackUrl.length <= 2048))
	)
}

function isBoundedConfirmation(
	value: unknown,
	now: number,
): value is MagicLinkCookiePayload {
	if (!value || typeof value !== 'object') return false
	const payload = value as Partial<MagicLinkCookiePayload>
	return (
		payload.v === 1 &&
		hasBoundedFields(payload) &&
		typeof payload.expiresAt === 'number' &&
		payload.expiresAt > now
	)
}

export function readMagicLinkCookie(
	value: string | undefined,
	secret: string,
	now?: Clock,
): MagicLinkConfirmation | null {
	if (!value || !secret) return null
	const separator = value.lastIndexOf('.')
	if (separator <= 0) return null
	const encoded = value.slice(0, separator)
	const providedSignatureText = value.slice(separator + 1)
	const expectedSignatureText = signature(encoded, secret)
	if (providedSignatureText.length !== expectedSignatureText.length) return null
	const providedSignature = Buffer.from(providedSignatureText, 'base64url')
	if (providedSignature.toString('base64url') !== providedSignatureText) return null
	const expectedSignature = Buffer.from(expectedSignatureText, 'base64url')
	if (
		providedSignature.length !== expectedSignature.length ||
		!timingSafeEqual(providedSignature, expectedSignature)
	) {
		return null
	}

	try {
		const payload: unknown = JSON.parse(
			Buffer.from(encoded, 'base64url').toString('utf8'),
		)
		if (!isBoundedConfirmation(payload, getNow(now))) return null
		return {
			token: payload.token,
			email: payload.email,
			callbackUrl: payload.callbackUrl,
		}
	} catch {
		return null
	}
}

function magicLinkCookie(value: string) {
	return serialize(MAGIC_LINK_COOKIE_NAME, value, {
		httpOnly: true,
		secure: true,
		sameSite: 'lax',
		path: '/',
		maxAge: MAGIC_LINK_COOKIE_MAX_AGE_SECONDS,
	})
}

function clearedMagicLinkCookie() {
	return serialize(MAGIC_LINK_COOKIE_NAME, '', {
		httpOnly: true,
		secure: true,
		sameSite: 'lax',
		path: '/',
		maxAge: 0,
		expires: new Date(0),
	})
}

function withSetCookie(response: Response, setCookie: string) {
	const headers = new Headers(response.headers)
	headers.append('set-cookie', setCookie)
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}

/**
 * A redirect to the confirmation page as a path, which the browser resolves
 * against the address it asked for. Behind a proxy or a tunnel `request.url`
 * carries the server's own host, so an absolute URL built from it sends the
 * browser to `localhost`, away from the origin the cookie was just set on.
 */
function confirmationRedirect(status: 303 | 307) {
	return new Response(null, {
		status,
		headers: {
			location: MAGIC_LINK_CONFIRMATION_PATH,
			'cache-control': 'no-store',
			'referrer-policy': 'no-referrer',
		},
	})
}

function readConfirmationFromCallback(request: Request) {
	const url = new URL(request.url)
	const token = url.searchParams.get('token')
	const email = url.searchParams.get('email')
	const callbackUrl = url.searchParams.get('callbackUrl')
	if (!token || token.length > 2048 || !email || email.length > 320) return null
	if (callbackUrl && callbackUrl.length > 2048) return null
	const confirmation = {
		token,
		email,
		callbackUrl,
	} satisfies MagicLinkConfirmation
	if (
		Buffer.byteLength(JSON.stringify(confirmation), 'utf8') >
		MAGIC_LINK_MAX_PAYLOAD_BYTES
	) {
		return null
	}
	return confirmation
}

/**
 * Where a link may send the browser: a path on this site, never anywhere else.
 * An absolute callback on the site's own origin becomes its path, for the same
 * proxy reason as `confirmationRedirect`.
 */
export function callbackPath(callbackUrl: string | null, siteUrl?: string) {
	if (!callbackUrl) return '/'
	try {
		const site = new URL(siteUrl ?? 'https://site.invalid')
		// Parsed the way a browser would, so a stray tab or backslash cannot
		// turn a path into another host.
		const target = new URL(callbackUrl, site)
		if (target.origin === site.origin)
			return `${target.pathname.replace(/^\/+/, '/')}${target.search}${target.hash}`
	} catch {
		// Not a URL: fall through to the home page.
	}
	return '/'
}

function isSameEmail(a: string | null | undefined, b: string) {
	return Boolean(a) && a!.trim().toLowerCase() === b.trim().toLowerCase()
}

/** Auth.js ignores extra slashes in its paths, so this does too. */
function isMagicLinkCallback(request: Request) {
	const parts = new URL(request.url).pathname.split('/').filter(Boolean)
	return `/${parts.join('/')}` === MAGIC_LINK_CALLBACK_PATH
}

/**
 * A link for the account this browser is already signed in as needs no token:
 * it goes straight to where it points. Nothing is consumed or granted, so a
 * second click on a one-time link (a transfer invite, an old login email) lands
 * where it meant to instead of on "this login link expired".
 */
function alreadySignedInRedirect(callbackUrl: string | null, siteUrl?: string) {
	return withSetCookie(
		new Response(null, {
			status: 303,
			headers: {
				location: callbackPath(callbackUrl, siteUrl),
				'cache-control': 'no-store',
				'referrer-policy': 'no-referrer',
			},
		}),
		clearedMagicLinkCookie(),
	)
}

/**
 * LEGACY LINK PATH. Emailed links now carry the token in a URL fragment
 * (`/login/verify#token=...`, see `magic-link-fragment.ts`), which never
 * reaches a server. This GET handler only serves links already sitting in
 * inboxes, whose query string the platform request log has already seen.
 * Remove it, `readConfirmationFromCallback` and the cookie path only after
 * every query-string link already issued has expired, including welcome,
 * redemption and transfer links (the longest explicit expiresAt). One hour
 * after the login-lifetime change deploys covers only new self-requested login
 * links, not old 24h tokens or transactional links. GET callbacks can then
 * fall through to `authHandler`.
 */
export function createMagicLinkGetHandler<RequestType extends Request>(
	authHandler: AuthHandler<RequestType>,
	options: MagicLinkGetOptions,
) {
	return async function handleMagicLinkGet(request: RequestType) {
		if (!isMagicLinkCallback(request)) return authHandler(request)
		if (request.method === 'HEAD') return new Response(null, { status: 204 })
		if (request.method !== 'GET') return authHandler(request)

		const confirmation = readConfirmationFromCallback(request)
		const response = confirmationRedirect(307)
		if (!confirmation || !options.secret) {
			return withSetCookie(response, clearedMagicLinkCookie())
		}
		if (
			options.signedInEmail &&
			isSameEmail(await options.signedInEmail(), confirmation.email)
		) {
			return alreadySignedInRedirect(confirmation.callbackUrl, options.siteUrl)
		}
		return withSetCookie(
			response,
			magicLinkCookie(
				sealMagicLink(confirmation, options.secret, getNow(options.now)),
			),
		)
	}
}

function cookieHeaderWithoutMagicLink(request: Request) {
	const values = parse(request.headers.get('cookie') ?? '')
	delete values[MAGIC_LINK_COOKIE_NAME]
	return Object.entries(values)
		.map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
		.join('; ')
}

function callbackRequest(request: Request, confirmation: MagicLinkConfirmation) {
	const url = new URL(MAGIC_LINK_CALLBACK_PATH, request.url)
	if (confirmation.callbackUrl) {
		url.searchParams.set('callbackUrl', confirmation.callbackUrl)
	}
	url.searchParams.set('token', confirmation.token)
	url.searchParams.set('email', confirmation.email)
	const headers = new Headers(request.headers)
	const remainingCookies = cookieHeaderWithoutMagicLink(request)
	if (remainingCookies) headers.set('cookie', remainingCookies)
	else headers.delete('cookie')
	headers.delete('content-length')
	// Asks Auth.js for JSON instead of a redirect. The redirect is the answer we read.
	headers.delete('x-auth-return-redirect')
	return new NextRequest(url, { method: 'POST', headers })
}

/**
 * A spent token on a transfer acceptance link lands on the transfer page, which
 * says what is true (still waiting, accepted, canceled, expired), instead of on
 * an expiry error. The token stays spent; only where the browser goes changes.
 */
function spentTokenTransferPath(
	response: Response,
	confirmation: MagicLinkConfirmation,
	siteUrl?: string,
) {
	const error = authErrorOf(response)
	// Auth.js reports a spent or unknown email token as Verification, and some
	// adapter failures on it as Configuration; the person holding the link sees
	// the same thing either way.
	if (error !== 'Verification' && error !== 'Configuration') return null
	return transferPathOf(
		callbackPath(confirmation.callbackUrl, siteUrl).split(/[?#]/, 1)[0]!,
	)
}

/** The error Auth.js sends the browser away with, if it refused the request. */
function authErrorOf(response: Response) {
	try {
		return new URL(
			response.headers.get('location') ?? '',
			'https://site.invalid',
		).searchParams.get('error')
	} catch {
		return null
	}
}

/**
 * Where a POST says it comes from: a form on this site, another site, or
 * nowhere, which no current browser does. Another site can make a visitor's
 * browser post here, so what it sends never counts against that visitor.
 */
function postSource(request: Request, siteUrl?: string) {
	const origin = request.headers.get('origin')
	const fetchSite = request.headers.get('sec-fetch-site')
	if (origin === new URL(siteUrl ?? request.url).origin) return 'own'
	// A no-referrer document can serialize a same-origin form's Origin as null.
	// Trust browser fetch metadata only when Origin is absent or opaque, never
	// to override an explicitly foreign Origin.
	if ((origin === null || origin === 'null') && fetchSite === 'same-origin')
		return 'own'
	return origin === null && fetchSite === null ? 'unknown' : 'other-site'
}

const refusal = (status: 400 | 403) =>
	new Response(null, { status, headers: { 'cache-control': 'no-store' } })

/** Nothing was tried, so the link they hold still works later. */
function tooManyTries(request: Request, callbackUrl: string) {
	const headers = {
		'cache-control': 'no-store',
		'referrer-policy': 'no-referrer',
	}
	const isPageLoad =
		request.headers.get('sec-fetch-mode') === 'navigate' ||
		(request.headers.get('accept') ?? '').includes('text/html')
	if (!isPageLoad)
		return new Response(null, {
			status: 429,
			headers: { ...headers, 'retry-after': '600' },
		})
	const query = new URLSearchParams({ error: 'TooManyLinks', callbackUrl })
	return new Response(null, {
		status: 303,
		headers: { ...headers, location: `/login?${query}` },
	})
}

/**
 * Try a link, unless this network was refused too often. Only Auth.js saying the
 * link is wrong, spent or expired counts; a failure on our side does not.
 */
async function tryLink(
	request: Request,
	confirmation: MagicLinkConfirmation,
	options: MagicLinkOptions,
	signIn: () => Response | Promise<Response>,
) {
	const tries = options.tries?.(request)
	if (tries && !(await tries.left())) return null
	const response = await signIn()
	const error = authErrorOf(response)
	const link = `${confirmation.email}\n${confirmation.token}`
	if (error === 'Verification') await tries?.refused(link)
	else if (!error && response.headers.has('location'))
		await tries?.accepted(link)
	return response
}

type BodyConfirmation =
	| { kind: 'none' }
	| { kind: 'rejected'; status: 400 | 403 }
	| { kind: 'confirmation'; confirmation: MagicLinkConfirmation }

/**
 * The fragment-link flow posts `token`, `email` and `callbackUrl` in the body
 * (urlencoded from the verify page's form, or JSON). A body without a token is
 * the legacy cookie form and falls through. Same-origin only, with the same
 * bounds as the cookie payload.
 */
async function readConfirmationFromBody(
	request: Request,
	options: MagicLinkOptions,
): Promise<BodyConfirmation> {
	const contentType = (request.headers.get('content-type') ?? '').toLowerCase()
	const isJson = contentType.startsWith('application/json')
	const isForm = contentType.startsWith('application/x-www-form-urlencoded')
	if (!isJson && !isForm) return { kind: 'none' }
	const declaredLength = Number(request.headers.get('content-length') ?? 0)
	if (declaredLength > MAGIC_LINK_MAX_BODY_BYTES) {
		return { kind: 'rejected', status: 400 }
	}

	let text: string
	try {
		text = await request.text()
	} catch {
		return { kind: 'rejected', status: 400 }
	}
	if (Buffer.byteLength(text, 'utf8') > MAGIC_LINK_MAX_BODY_BYTES) {
		return { kind: 'rejected', status: 400 }
	}

	let raw: { token?: unknown; email?: unknown; callbackUrl?: unknown }
	if (isJson) {
		try {
			const parsed: unknown = JSON.parse(text)
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
				return { kind: 'rejected', status: 400 }
			}
			raw = parsed
		} catch {
			return { kind: 'rejected', status: 400 }
		}
	} else {
		const params = new URLSearchParams(text)
		if (!params.has('token')) return { kind: 'none' }
		raw = {
			token: params.get('token'),
			email: params.get('email'),
			callbackUrl: params.get('callbackUrl') || null,
		}
	}
	if (raw.token === undefined) return { kind: 'none' }

	if (postSource(request, options.siteUrl) !== 'own') {
		return { kind: 'rejected', status: 403 }
	}
	const expectedOrigin = new URL(options.siteUrl ?? request.url).origin

	const candidate = {
		token: raw.token,
		email: raw.email,
		callbackUrl: raw.callbackUrl === undefined ? null : raw.callbackUrl,
	}
	if (!hasBoundedFields(candidate)) return { kind: 'rejected', status: 400 }
	const confirmation = {
		token: candidate.token as string,
		email: candidate.email as string,
		callbackUrl:
			candidate.callbackUrl === null
				? null
				: callbackPath(candidate.callbackUrl as string, expectedOrigin),
	} satisfies MagicLinkConfirmation
	if (
		Buffer.byteLength(JSON.stringify(confirmation), 'utf8') >
		MAGIC_LINK_MAX_PAYLOAD_BYTES
	) {
		return { kind: 'rejected', status: 400 }
	}
	return { kind: 'confirmation', confirmation }
}

export function createMagicLinkConfirmHandler(
	authHandler: AuthHandler<NextRequest>,
	options: MagicLinkOptions,
) {
	return async function handleMagicLinkConfirmation(request: Request) {
		const body = await readConfirmationFromBody(request, options)
		if (body.kind === 'rejected') {
			const source = postSource(request, options.siteUrl)
			const tries =
				source === 'other-site' ? undefined : options.tries?.(request)
			if (tries && !(await tries.left())) return tooManyTries(request, '/')
			await tries?.refused('')
			return refusal(body.status)
		}
		const cookies = parse(request.headers.get('cookie') ?? '')
		const confirmation =
			body.kind === 'confirmation'
				? body.confirmation
				: readMagicLinkCookie(
						cookies[MAGIC_LINK_COOKIE_NAME],
						options.secret,
						options.now,
					)
		if (!confirmation) {
			return withSetCookie(
				confirmationRedirect(303),
				clearedMagicLinkCookie(),
			)
		}

		const response = await tryLink(request, confirmation, options, () =>
			authHandler(callbackRequest(request, confirmation)),
		)
		if (!response) {
			return tooManyTries(
				request,
				callbackPath(confirmation.callbackUrl, options.siteUrl),
			)
		}
		const transferPath = spentTokenTransferPath(
			response,
			confirmation,
			options.siteUrl,
		)
		if (transferPath) {
			return withSetCookie(
				new Response(null, {
					status: 303,
					headers: {
						location: `${transferPath}?link=used`,
						'cache-control': 'no-store',
						'referrer-policy': 'no-referrer',
					},
				}),
				clearedMagicLinkCookie(),
			)
		}
		return withSetCookie(response, clearedMagicLinkCookie())
	}
}

/**
 * Every other Auth.js POST. The callback signs in from a POST too. Our own form
 * never uses it (it goes through the confirm route), but a link can be tried
 * here, so the same limit holds.
 */
export function createMagicLinkPostHandler(
	authHandler: AuthHandler<NextRequest>,
	options: MagicLinkOptions,
) {
	return async function handleMagicLinkPost(request: NextRequest) {
		if (!isMagicLinkCallback(request)) return authHandler(request)
		if (postSource(request, options.siteUrl) === 'other-site')
			return refusal(403)
		const { searchParams } = new URL(request.url)
		const confirmation = {
			token: searchParams.get('token') ?? '',
			email: searchParams.get('email') ?? '',
			callbackUrl: searchParams.get('callbackUrl'),
		} satisfies MagicLinkConfirmation
		const response = await tryLink(request, confirmation, options, () =>
			authHandler(callbackRequest(request, confirmation)),
		)
		return (
			response ??
			tooManyTries(
				request,
				callbackPath(confirmation.callbackUrl, options.siteUrl),
			)
		)
	}
}

export const MAGIC_LINK_CONFIRMATION_FORM_ACTION = MAGIC_LINK_CONFIRM_PATH
