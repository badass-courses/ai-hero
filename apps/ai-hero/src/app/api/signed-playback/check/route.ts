import { answerServerCheck } from '@/lib/signed-playback-server-check'

const MAX_BYTES = 100_000

/**
 * For `scripts/c5-signed-playback-ids.ts --check`: passes made with the key this
 * server holds, for a caller who holds the same key. Works with signed playback
 * off, so the key can be tested before it is switched on.
 */
export async function POST(request: Request) {
	const refused = () =>
		Response.json({ error: 'Unauthorized' }, { status: 401 })
	if (Number(request.headers.get('content-length')) > MAX_BYTES)
		return refused()
	const question = await request.text()
	if (question.length > MAX_BYTES) return refused()
	const answer = answerServerCheck(question, {
		keyId: process.env.MUX_SIGNING_KEY_ID,
		privateKey: process.env.MUX_SIGNING_KEY_PRIVATE,
	})
	if (!answer) return refused()
	return Response.json(answer, { headers: { 'Cache-Control': 'no-store' } })
}
