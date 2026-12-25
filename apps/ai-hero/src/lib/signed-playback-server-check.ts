import { createPrivateKey, createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'

import {
	mintPlaybackTokens,
	signWithMuxKey,
	type PlaybackTokens,
} from './signed-playback'

/**
 * Lets the operator script test the key the live server really holds.
 *
 * The question is signed with the Mux signing key itself, so only someone who
 * could already make a pass can ask for one. The audience is ours: Mux has no
 * use for the question, and a viewer's pass is not a question.
 */
export const SERVER_CHECK_PATH = '/api/signed-playback/check'
const AUDIENCE = 'aih-signed-playback-check'
const QUESTION_SECONDS = 5 * 60
export const MAX_CHECK_IDS = 500

type SigningKey = { keyId: string; privateKey: string }

const questionSchema = z.object({
	aud: z.literal(AUDIENCE),
	exp: z.number(),
	playbackIds: z.array(z.string().min(1).max(128)).min(1).max(MAX_CHECK_IDS),
})
const passesSchema: z.ZodType<PlaybackTokens> = z.object({
	playback: z.string(),
	playbackAllowing480p: z.string(),
	thumbnail: z.string(),
	storyboard: z.string(),
})
const answerSchema = z.object({ passes: z.array(passesSchema) })

export function askServerCheck(
	playbackIds: string[],
	key: SigningKey,
	now = Math.floor(Date.now() / 1000),
) {
	return signWithMuxKey({
		claims: { aud: AUDIENCE, exp: now + QUESTION_SECONDS, playbackIds },
		...key,
	})
}

/** The passes for each id, made with this server's key, or null if not asked properly. */
export function answerServerCheck(
	question: string,
	key: Partial<SigningKey>,
	now = Math.floor(Date.now() / 1000),
): z.infer<typeof answerSchema> | null {
	const { keyId, privateKey } = key
	const [head, claims, signature, ...rest] = question.split('.')
	if (!keyId || !privateKey || !head || !claims || !signature || rest.length)
		return null
	try {
		const decode = (part: string): unknown =>
			JSON.parse(Buffer.from(part, 'base64url').toString())
		const publicKey = createPublicKey(
			createPrivateKey(Buffer.from(privateKey, 'base64')),
		)
		if (
			!verify(
				'RSA-SHA256',
				Buffer.from(`${head}.${claims}`),
				publicKey,
				Buffer.from(signature, 'base64url'),
			) ||
			// The private half alone is not enough: Mux looks the key up by id.
			(decode(head) as { kid?: string }).kid !== keyId
		)
			return null
		const { exp, playbackIds } = questionSchema.parse(decode(claims))
		if (exp <= now || exp > now + 2 * QUESTION_SECONDS) return null
		return {
			passes: playbackIds.map((playbackId) =>
				mintPlaybackTokens({ playbackId, keyId, privateKey, now }),
			),
		}
	} catch {
		// Never surface the exception: crypto errors can contain key material.
		return null
	}
}

/** The operator's side. Returns null when the server would not answer. */
export async function fetchServerPasses({
	fetch,
	server,
	playbackIds,
	...key
}: SigningKey & {
	fetch: typeof globalThis.fetch
	server: string
	playbackIds: string[]
}) {
	const passes: PlaybackTokens[] = []
	for (let i = 0; i < playbackIds.length; i += MAX_CHECK_IDS) {
		const some = playbackIds.slice(i, i + MAX_CHECK_IDS)
		const response = await fetch(new URL(SERVER_CHECK_PATH, server), {
			method: 'POST',
			body: askServerCheck(some, key),
			headers: { 'Content-Type': 'application/jwt' },
			redirect: 'error',
			signal: AbortSignal.timeout(30_000),
		}).catch(() => null)
		if (!response?.ok)
			return { status: response?.status ?? 0, passes: null } as const
		const answer = answerSchema.safeParse(
			await response.json().catch(() => null),
		)
		if (!answer.success || answer.data.passes.length !== some.length)
			return { status: response.status, passes: null } as const
		passes.push(...answer.data.passes)
	}
	return { status: 200, passes } as const
}
