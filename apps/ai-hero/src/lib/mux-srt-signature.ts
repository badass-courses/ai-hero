import { createHmac, timingSafeEqual } from 'node:crypto'
import { env } from '@/env.mjs'

const signingSecret = () => env.NEXTAUTH_SECRET

const TTL_SECONDS = 24 * 60 * 60
const SKEW_SECONDS = 5 * 60
const nowSeconds = () => Math.floor(Date.now() / 1000)

// Same key and format as transcription callbacks, separate purpose: a Deepgram
// callback must never authorize a caption read (or vice versa).
const mac = (secret: string, videoResourceId: string, exp: number) =>
	createHmac('sha256', secret)
		.update(`coursebuilder:mux-srt:v1:${videoResourceId}:${exp}`)
		.digest('hex')

export function signedMuxSrtUrl({
	siteRootUrl,
	videoResourceId,
}: {
	siteRootUrl: string
	videoResourceId: string
}) {
	const secret = signingSecret()
	if (!secret || !videoResourceId) throw new Error('Cannot sign Mux SRT URL')
	const url = new URL('/api/coursebuilder/srt/internal', siteRootUrl)
	const exp = nowSeconds() + TTL_SECONDS
	url.searchParams.set('videoResourceId', videoResourceId)
	url.searchParams.set('exp', String(exp))
	// Unlike `sig`, `signature` is redacted by withSkill's request telemetry.
	url.searchParams.set('signature', mac(secret, videoResourceId, exp))
	return url.toString()
}

export function verifyMuxSrtUrl(url: URL) {
	const secret = signingSecret()
	const single = (name: string) => {
		const values = url.searchParams.getAll(name)
		return values.length === 1 ? values[0] : undefined
	}
	const id = single('videoResourceId')
	const exp = single('exp')
	const signature = single('signature')
	if (!secret || !id || !exp || !signature) return false
	if (!/^\d{1,12}$/.test(exp) || !/^[a-f0-9]{64}$/.test(signature)) return false
	const now = nowSeconds()
	const expiresAt = Number(exp)
	if (expiresAt <= now || expiresAt > now + TTL_SECONDS + SKEW_SECONDS)
		return false
	return timingSafeEqual(
		Buffer.from(mac(secret, id, expiresAt)),
		Buffer.from(signature),
	)
}
