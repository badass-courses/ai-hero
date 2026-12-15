import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	findFirst: vi.fn(),
	getServerAuthSession: vi.fn(),
	middleware: vi.fn<[{ input: { parentResourceId?: string } }], Promise<unknown>>(),
}))

vi.mock('@/db', () => ({
	db: { query: { contentResource: { findFirst: mocks.findFirst } } },
}))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: vi.fn() } }))
vi.mock('@/server/auth', () => ({ getServerAuthSession: mocks.getServerAuthSession }))
vi.mock('uploadthing/next', () => ({
	createUploadthing: () => () => ({
		input: () => ({
			middleware: (fn: Parameters<typeof mocks.middleware.mockImplementation>[0]) => {
				mocks.middleware.mockImplementation(fn)
				return { onUploadComplete: () => ({}) }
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
