import { S3Client } from '@aws-sdk/client-s3'
import { afterEach, expect, it, vi } from 'vitest'

const { mail, serverMail, upload } = vi.hoisted(() => ({
	mail: vi.fn(async () => ({ MessageID: 'test-message' })),
	serverMail: vi.fn(async () => {}),
	upload: vi.fn(async () => new Response(null, { status: 204 })),
}))
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/db/schema', () => ({ accounts: {} }))
vi.mock('@/server/with-skill', () => ({
	withSkill: (handler: unknown) => handler,
}))
vi.mock('@/uploadthing/core', () => ({ ourFileRouter: {} }))
vi.mock('uploadthing/next', () => ({
	createRouteHandler: () => ({ GET: upload, POST: upload }),
}))
vi.mock('@coursebuilder/utils/send-an-email', () => ({ sendAnEmail: mail }))
vi.mock('@coursebuilder/email/send-server-email', () => ({
	sendServerEmail: serverMail,
}))

import { POST as uploadthingPOST } from '@/app/api/uploadthing/route'
import { createCrashCoursePurchaserTagger } from '@/coursebuilder/crash-course-purchaser-kit-v4'
import { sendAnEmail } from '@/coursebuilder/send-email'
import { createCourseSyncMuxClient } from '@/course-sync/mux-client'
import { createS3CourseSyncSnapshotStore } from '@/course-sync/s3-snapshot-store'
import { fetchAsDiscordBot } from '@/lib/discord-query'
import { slackCall } from '@/utils/slack-client'
import { NextRequest } from 'next/server'

afterEach(() => {
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
	vi.clearAllMocks()
})

it.each(['preview', 'production'])(
	'guards the provider transports on %s',
	async (deployment) => {
		vi.stubEnv('VERCEL_ENV', deployment)
		const preview = deployment === 'preview'
		const safeRequest = new NextRequest(
			'https://example.test/api/uploadthing',
			{ method: 'POST' },
		)
		const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
			const url = new URL(String(input))
			switch (url.hostname) {
				case 'discord.com':
					return new Response(null, { status: 204 })
				case 'slack.com':
					return Response.json({ ok: true, ts: '123' })
				case 'api.kit.com':
					return Response.json({ subscriber: { id: '123' } })
				case 'api.mux.com':
					return Response.json({ data: { id: 'asset', status: 'preparing' } })
				default:
					throw new Error('Unexpected provider')
			}
		})
		vi.stubGlobal('fetch', mockFetch)
		vi.spyOn(console, 'info').mockImplementation(() => {})
		const s3 = new S3Client({ region: 'us-east-1' })
		const s3Send = vi.spyOn(s3, 'send').mockImplementation(async () => ({}))
		const store = createS3CourseSyncSnapshotStore({
			bucket: 'test-bucket',
			region: 'us-east-1',
			accessKeyId: 'test',
			secretAccessKey: 'test',
			client: s3,
		})
		const mux = createCourseSyncMuxClient({
			accessTokenId: 'test',
			secretKey: 'test',
			fetchImpl: mockFetch,
		})
		const kit = createCrashCoursePurchaserTagger({
			apiKey: 'test',
			fetcher: mockFetch,
		})

		expect((await uploadthingPOST(safeRequest)).status).toBe(
			preview ? 404 : 204,
		)
		expect(
			(
				await fetchAsDiscordBot('guilds/test/members/test/roles/test', {
					method: 'PUT',
				})
			).status,
		).toBe(preview ? 403 : 204)
		expect((await slackCall('chat.postMessage', {})).ok).toBe(!preview)
		await expect(kit('123')).resolves.toEqual({ subscriberId: '123' })

		const writes = [
			mux.createAsset({
				url: 'https://fixture.test/video',
				passthrough: 'fixture',
			}),
			store.putManifest({
				key: 'test',
				bytes: new Uint8Array(0),
				sha256: '00'.repeat(32),
			}),
			sendAnEmail({
				Component: () => {
					throw new Error('Mock should not render')
				},
				componentProps: {},
				Subject: 'test',
				To: 'test@example.test',
				logAs: { message: 'test', userId: null },
			}),
		]
		const outcomes = await Promise.allSettled(writes)
		expect(outcomes.map((result) => result.status)).toEqual(
			Array(3).fill(preview ? 'rejected' : 'fulfilled'),
		)
		expect(mockFetch).toHaveBeenCalledTimes(preview ? 0 : 4)
		for (const provider of [s3Send, mail, upload])
			expect(provider).toHaveBeenCalledTimes(preview ? 0 : 1)
	},
)
