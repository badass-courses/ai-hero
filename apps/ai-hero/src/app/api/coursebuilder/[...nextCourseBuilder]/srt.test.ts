import { createHmac } from 'node:crypto'
import { getAbility } from '@/ability'
import { signedMuxSrtUrl } from '@/lib/mux-srt-signature'
import {
	signedTranscriptionCallbackUrl,
	verifyTranscriptionCallback,
} from '@/lib/transcription-callback-signature'
import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'

import { DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT } from './route'

const mocks = vi.hoisted(() => ({
	core: vi.fn(),
	log: vi.fn(),
	auth: vi.fn(),
	find: vi.fn(),
}))
vi.mock('@/env.mjs', () => ({ env: { NEXTAUTH_SECRET: 'test-only' } }))
vi.mock('@/db', () => ({
	db: { query: { contentResource: { findFirst: mocks.find } } },
}))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.auth }))
vi.mock('@/coursebuilder/course-builder-config', () => ({
	GET: mocks.core,
	POST: mocks.core,
}))
vi.mock('@/coursebuilder/protect-commerce-request', () => ({
	protectCommerceRequest: async (request: NextRequest) => ({ request }),
	isProtectedCommerceRequest: () => false,
}))
vi.mock('@/coursebuilder/stripe-provider', () => ({
	stripeProvider: { options: { paymentsAdapter: { stripe: {} } } },
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: {} }))
vi.mock('@/lib/c5-pricing/server-checkout', () => ({
	expireC5SiblingSessions: vi.fn(),
}))
vi.mock('@/lib/buy-path/server', () => ({ emitBuyPath: vi.fn() }))
vi.mock('@/lib/buy-path/legacy-logger', () => ({
	installBuyPathLegacyAliases: vi.fn(),
}))
vi.mock('@/server/logger', () => ({
	createRequestContext: () => ({ requestId: 'test' }),
	withLogContext: (_context: unknown, run: () => unknown) => run(),
	serializeError: String,
	log: { info: mocks.log, error: mocks.log, warn: mocks.log },
}))

const base = 'https://example.test/api/coursebuilder/srt'
const video = {
	id: 'video-1',
	type: 'videoResource',
	createdById: 'author',
	deletedAt: null,
	fields: { srt: '1\n00:00:00,000 --> 00:00:01,000\nTest\n' },
}
const get = (url: string | URL) => GET(new NextRequest(url))
const publicUrl = `${base}?videoResourceId=${video.id}`
const internal = `${base}/internal?videoResourceId=${video.id}`
const signed = (ttl = 3600) => {
	const exp = Math.floor(Date.now() / 1000) + ttl
	const signature = createHmac('sha256', 'test-only')
		.update(`coursebuilder:mux-srt:v1:${video.id}:${exp}`)
		.digest('hex')
	return `${internal}&exp=${exp}&signature=${signature}`
}
function signIn(id: string, role: string) {
	const user = { id, roles: [{ name: role }] }
	mocks.auth.mockResolvedValue({
		session: { user },
		ability: getAbility({ user }),
	})
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.auth.mockResolvedValue({ session: null, ability: getAbility() })
	mocks.find.mockResolvedValue(video)
	mocks.core.mockImplementation(() => new Response('unguarded'))
})

it('reserves every non-GET method and normalized SRT alias before Course Builder', async () => {
	for (const [method, handler] of Object.entries({
		POST,
		HEAD,
		OPTIONS,
		PUT,
		PATCH,
		DELETE,
	})) {
		for (const url of [publicUrl, signed()]) {
			expect((await handler(new NextRequest(url, { method }))).status).toBe(404)
		}
	}
	for (const path of [
		'//srt',
		'/%73rt',
		'/%73rt/internal',
		'/srt%2Finternal',
		'/%zz',
	]) {
		const url = `https://example.test/api/coursebuilder${path}?videoResourceId=video-1`
		expect((await get(url)).status).toBe(404)
		expect((await POST(new NextRequest(url, { method: 'POST' }))).status).toBe(
			404,
		)
	}
	expect(mocks.core).not.toHaveBeenCalled()
})

it('serves the upload signer URL, redacts the signature and keeps Deepgram separate', async () => {
	const url = new URL(
		signedMuxSrtUrl({ siteRootUrl: base, videoResourceId: video.id }),
	)
	const signature = url.searchParams.get('signature')!
	const response = await get(url)
	expect(response.status).toBe(200)
	expect(await response.text()).toBe(video.fields.srt)
	const telemetry = JSON.stringify(mocks.log.mock.calls)
	expect(telemetry).toContain('REDACTED')
	expect(telemetry).not.toContain(signature)
	url.pathname = '/api/coursebuilder/webhook/deepgram'
	url.searchParams.set('sig', signature)
	expect(verifyTranscriptionCallback('test-only', url)).toBe(false)
})

it('requires a signature even for editors, before any resource lookup', async () => {
	signIn('admin', 'admin')
	const callback = new URL(
		signedTranscriptionCallbackUrl('test-only')({
			baseUrl: `${base}/internal`,
			params: { videoResourceId: video.id },
		}),
	)
	callback.searchParams.set('signature', callback.searchParams.get('sig')!)
	for (const url of [
		internal,
		`${internal}&exp=bad&signature=bad`,
		signed(-1),
		signed(48 * 60 * 60),
		signed().replace(/signature=.*/, 'signature=bad'),
		signed().replace(video.id, 'video-2'),
		`${signed()}&videoResourceId=video-2`,
		callback,
		`${base}/other?videoResourceId=video-1`,
	]) {
		expect((await get(url)).status).toBe(404)
	}
	expect(mocks.core).not.toHaveBeenCalled()
	expect(mocks.find).not.toHaveBeenCalled()
})

it('serves only SRT to a signed Mux request without a session', async () => {
	const response = await get(signed())
	expect(response.status).toBe(200)
	expect(await response.text()).toBe(video.fields.srt)
	expect(response.headers.get('cache-control')).toContain('no-store')
	expect(mocks.auth).not.toHaveBeenCalled()
	expect(mocks.core).not.toHaveBeenCalled()
})

it('hides public captions from signed-out viewers, learners and unrelated contributors', async () => {
	expect((await get(publicUrl)).status).toBe(404)
	signIn('viewer', 'user')
	expect((await get(publicUrl)).status).toBe(404)
	signIn('other', 'contributor')
	expect((await get(publicUrl)).status).toBe(404)
	expect(mocks.core).not.toHaveBeenCalled()
})

it.each([
	['author', 'contributor'],
	['staff', 'admin'],
])('allows a session that can edit this video (%s)', async (id, role) => {
	signIn(id, role)
	const response = await get(publicUrl)
	expect(response.status).toBe(200)
	expect(await response.text()).toBe(video.fields.srt)
	expect(mocks.core).not.toHaveBeenCalled()
})

it('hides missing, deleted, non-video and captionless resources on both paths', async () => {
	signIn('admin', 'admin')
	for (const row of [
		undefined,
		{ ...video, type: 'lesson' },
		{ ...video, id: 'video-2' },
		{ ...video, deletedAt: new Date() },
		{ ...video, fields: {} },
	]) {
		mocks.find.mockResolvedValue(row)
		expect((await get(publicUrl)).status).toBe(404)
		expect((await get(signed())).status).toBe(404)
	}
})
