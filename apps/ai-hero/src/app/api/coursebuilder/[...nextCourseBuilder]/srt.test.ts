import { createHmac } from 'node:crypto'
import { getAbility } from '@/ability'
import { signedTranscriptionCallbackUrl } from '@/lib/transcription-callback-signature'
import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'

import { GET } from './route'

const mocks = vi.hoisted(() => ({
	core: vi.fn(),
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
	POST: vi.fn(),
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
vi.mock('@/server/with-skill', () => ({
	withSkill: (handler: unknown) => handler,
}))
vi.mock('@/lib/buy-path/server', () => ({ emitBuyPath: vi.fn() }))
vi.mock('@/lib/buy-path/legacy-logger', () => ({
	installBuyPathLegacyAliases: vi.fn(),
}))
vi.mock('@/server/logger', () => ({ log: {} }))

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

it('allows a session that can edit this video', async () => {
	signIn('author', 'contributor')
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
