import { inspect } from 'node:util'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	findFirst: vi.fn(),
	getServerAuthSession: vi.fn(),
	onUploadComplete: vi.fn(),
	send: vi.fn(),
	middleware: vi.fn<[{ input: { parentResourceId?: string } }], Promise<unknown>>(),
}))

vi.mock('@/db', () => ({
	db: { query: { contentResource: { findFirst: mocks.findFirst } } },
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: mocks.send } }))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.getServerAuthSession }))
vi.mock('uploadthing/next', () => ({
	createUploadthing: () => () => ({
		input: () => ({
			middleware: (fn: Parameters<typeof mocks.middleware.mockImplementation>[0]) => {
				mocks.middleware.mockImplementation(fn)
				return {
					onUploadComplete: (complete: (opts: unknown) => unknown) => {
						mocks.onUploadComplete.mockImplementation(complete)
						return {}
					},
				}
			},
		}),
	}),
}))

import './core'

const user = { id: 'editor' }
const lesson = {
	id: 'lesson~fixture',
	type: 'lesson',
	createdById: user.id,
	deletedAt: null,
}

const authorizeUpload = (parentResourceId?: string) =>
	mocks.middleware({ input: { parentResourceId } })

describe('video upload parent authorization', () => {
	beforeEach(() => {
		mocks.findFirst.mockReset()
		mocks.findFirst.mockResolvedValue(lesson)
		mocks.getServerAuthSession.mockResolvedValue({
			session: { user },
			ability: {
				can: (action: string, resource: string | typeof lesson) =>
					action === 'create' ||
					(typeof resource !== 'string' && resource.createdById === user.id),
			},
		})
	})

	it('passes the exact authorized parent through in upload metadata', async () => {
		await expect(authorizeUpload(lesson.id)).resolves.toEqual({
			user,
			userId: user.id,
			parentResourceId: lesson.id,
		})
	})

	it('does not attach on an unattached upload', async () => {
		await expect(authorizeUpload()).resolves.toEqual({ user, userId: user.id })
		expect(mocks.findFirst).not.toHaveBeenCalled()
	})

	it('denies suffix-only input even if a row is returned', async () => {
		await expect(authorizeUpload('fixture')).rejects.toThrow('Unauthorized')
	})

	it.each([
		{ createdById: 'other-editor' },
		{ type: 'question' },
		{ deletedAt: new Date() },
	])('denies an ineligible stored parent (%j)', async (override) => {
		mocks.findFirst.mockResolvedValue({ ...lesson, ...override })
		await expect(authorizeUpload(lesson.id)).rejects.toThrow('Unauthorized')
	})
})

it('logs only the file key and the user id when an upload completes', async () => {
	const printed: unknown[] = []
	const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
		(method) =>
			vi.spyOn(console, method).mockImplementation((...args) => {
				printed.push(...args)
			}),
	)
	const uploader = { id: 'editor', email: 'made-up@example.test' }
	const file = {
		key: 'file-key',
		name: 'lesson.mp4',
		url: 'https://files.example.test/file-key',
	}

	const result = await mocks.onUploadComplete({
		req: new Request('https://app.example.test/api/uploadthing', {
			headers: { cookie: 'session=made-up-session' },
		}),
		metadata: { user: uploader, userId: uploader.id },
		file,
	})
	spies.forEach((spy) => spy.mockRestore())

	expect(printed).toEqual([
		'Upload complete',
		{ userId: 'editor', fileKey: 'file-key' },
	])
	expect(inspect(printed, { depth: Infinity })).not.toContain('made-up')
	expect(result).toEqual({ uploadedByUserId: 'editor' })
	expect(mocks.send).toHaveBeenCalledWith(
		expect.objectContaining({
			data: expect.objectContaining({
				fileKey: 'file-key',
				originalMediaUrl: file.url,
			}),
			user: uploader,
		}),
	)
})
