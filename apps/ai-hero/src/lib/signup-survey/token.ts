import {
	createHash,
	createHmac,
	randomBytes,
	timingSafeEqual,
} from 'node:crypto'
import { z } from 'zod'

export const SIGNUP_SURVEY_TTL_SECONDS = 15 * 60

const claimsSchema = z.object({
	contactId: z.string().min(1).max(255),
	source: z.enum(['kit', 'drovr']),
	sessionId: z.string().regex(/^[\w-]{32}$/),
	expiresAt: z.number().int(),
})
export type SignupSurveyGrant = z.infer<typeof claimsSchema>

function mac({
	secret,
	proof,
	payload,
}: {
	secret: string
	proof: string
	payload: string
}) {
	return createHmac('sha256', secret)
		.update(JSON.stringify(['aihero:signup-survey:v1', proof, payload]))
		.digest()
}

export function issueSignupSurveyToken(args: {
	secret: string
	contactId: string
	source: SignupSurveyGrant['source']
	now?: number
}) {
	const claims = claimsSchema.parse({
		contactId: args.contactId,
		source: args.source,
		sessionId: randomBytes(24).toString('base64url'),
		expiresAt: (args.now ?? Date.now()) + SIGNUP_SURVEY_TTL_SECONDS * 1000,
	})
	const proof = randomBytes(32).toString('base64url')
	const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
	const signature = mac({ secret: args.secret, proof, payload }).toString(
		'base64url',
	)
	return { proof, token: `${payload}.${signature}` }
}

export function readSignupSurveyToken(args: {
	secret: string | undefined
	proof: string | undefined
	token: string | null
	now?: number
}): SignupSurveyGrant | null {
	const { secret, proof, token } = args
	if (!secret || !proof || !token || token.length > 2400) return null
	if (!/^[\w-]{43}$/.test(proof)) return null
	const [payload, signature, extra] = token.split('.')
	if (
		!payload ||
		!signature ||
		extra !== undefined ||
		!/^[\w-]+$/.test(payload) ||
		!/^[\w-]{43}$/.test(signature)
	)
		return null
	const given = Buffer.from(signature, 'base64url')
	const expected = mac({ secret, proof, payload })
	if (given.length !== expected.length || !timingSafeEqual(given, expected))
		return null
	try {
		const claims = claimsSchema.safeParse(
			JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')),
		)
		return claims.success && claims.data.expiresAt > (args.now ?? Date.now())
			? claims.data
			: null
	} catch {
		return null
	}
}

export function signupSurveyAnswerId(sessionId: string, step: number) {
	return createHash('sha256')
		.update(JSON.stringify(['aihero:signup-survey:answer:v1', sessionId, step]))
		.digest('hex')
}
