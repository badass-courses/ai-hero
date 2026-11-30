import {
	createHash,
	createHmac,
	randomBytes,
	timingSafeEqual,
} from 'node:crypto'
import { z } from 'zod'

import {
	SIGNUP_SURVEY_COOKIE,
	signupSurveyPlacement,
	type SignupSurveyPlacement,
} from './contract'

export const SIGNUP_SURVEY_TTL_SECONDS = 15 * 60
export const SIGNUP_SURVEY_CONFIRMATION_SECONDS = 24 * 60 * 60
// The stored ownership must survive the 24-hour wait plus queue/retry delay.
export const SIGNUP_SURVEY_OWNERSHIP_SECONDS = 48 * 60 * 60

const id = z.string().min(1).max(255)
const base = z.object({
	sessionId: z.string().regex(/^[\w-]{32}$/),
	expiresAt: z.number().int(),
	placement: signupSurveyPlacement.default('unknown'),
})
const claimsSchema = z.discriminatedUnion('source', [
	base.extend({ source: z.literal('kit') }),
	base.extend({ source: z.literal('drovr'), contactId: id, formId: id }),
])
export type SignupSurveyGrant = z.infer<typeof claimsSchema>
export type SignupSurveyContact =
	| { source: 'kit' }
	| { source: 'drovr'; contactId: string; formId: string }

// The latest offer replaces the proof on each path, bounding browser state.
export const signupSurveyCookie = () => SIGNUP_SURVEY_COOKIE

function mac({
	secret,
	proof,
	payload,
	domain = 'aihero:signup-survey:v1',
}: {
	secret: string
	proof: string
	payload: string
	domain?: string
}) {
	return createHmac('sha256', secret)
		.update(JSON.stringify([domain, proof, payload]))
		.digest()
}

export function issueSignupSurveyToken({
	secret,
	now,
	...identity
}: SignupSurveyContact & {
	secret: string
	now?: number
	placement?: SignupSurveyPlacement
}) {
	const issuedAt = now ?? Date.now()
	const claims = claimsSchema.parse({
		...identity,
		sessionId: randomBytes(24).toString('base64url'),
		expiresAt: issuedAt + SIGNUP_SURVEY_TTL_SECONDS * 1000,
	})
	const proof = randomBytes(32).toString('base64url')
	const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
	const signature = mac({ secret, proof, payload }).toString('base64url')
	return {
		proof,
		sessionId: claims.sessionId,
		cookieName: signupSurveyCookie(),
		token: `${payload}.${signature}`,
		confirmationValue:
			claims.source === 'drovr'
				? signConfirmationCookie(secret, {
						...claims,
						expiresAt: issuedAt + SIGNUP_SURVEY_CONFIRMATION_SECONDS * 1000,
					})
				: undefined,
	}
}

export function readSignupSurveyToken(args: {
	secret: string | undefined
	proof: string | undefined | ((cookieName: string) => string | undefined)
	token: string | null
	now?: number
}): SignupSurveyGrant | null {
	const proof =
		typeof args.proof === 'function'
			? args.proof(signupSurveyCookie())
			: args.proof
	if (!proof || !/^[\w-]{43}$/.test(proof)) return null
	return verifyGrant(args.secret, args.token, proof, args.now ?? Date.now())
}

function verifyGrant(
	secret: string | undefined,
	token: string | null,
	proof: string,
	now: number,
	domain?: string,
) {
	if (!secret || !token || token.length > 2400) return null
	const [payload, signature, extra] = token.split('.')
	if (
		!payload ||
		!signature ||
		extra !== undefined ||
		!/^[\w-]+$/.test(payload) ||
		!/^[\w-]{43}$/.test(signature)
	)
		return null
	try {
		const claims = claimsSchema.safeParse(
			JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')),
		)
		if (!claims.success || claims.data.expiresAt <= now) return null
		const given = Buffer.from(signature, 'base64url')
		const expected = mac({ secret, proof, payload, domain })
		return given.length === expected.length && timingSafeEqual(given, expected)
			? claims.data
			: null
	} catch {
		return null
	}
}

// The confirmation path gets a separate credential, not the answer proof
// or the answer token. It cannot authenticate an answer, even if copied.
const confirmationDomain = 'aihero:signup-survey:confirmation:v1'
function signConfirmationCookie(secret: string, claims: SignupSurveyGrant) {
	const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
	const signature = mac({
		secret,
		proof: '',
		payload,
		domain: confirmationDomain,
	}).toString('base64url')
	return `${payload}.${signature}`
}

export function readConfirmationCookie(
	secret: string | undefined,
	name: string,
	value: string,
) {
	const grant = verifyGrant(secret, value, '', Date.now(), confirmationDomain)
	return grant?.source === 'drovr' && signupSurveyCookie() === name
		? grant
		: null
}

export function signupSurveyAnswerId(sessionId: string, step: number) {
	return createHash('sha256')
		.update(JSON.stringify(['aihero:signup-survey:answer:v1', sessionId, step]))
		.digest('hex')
}
