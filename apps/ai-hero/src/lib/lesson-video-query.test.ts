import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getLessonVideoPlaybackResource } from './lesson-video-query'

const mocks = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock('@/db', () => ({ db: { execute: mocks.execute } }))
vi.mock('@/server/logger', () => ({ log: { error: vi.fn() } }))
vi.mock('./lesson-transcript-cache', () => ({
	getUncachedLessonVideoTranscript: vi.fn(),
}))

/** One stored video, answering only for the columns the query asks for. */
const fields: Record<string, string> = {
	muxPlaybackId: 'public-1',
	muxAssetId: 'asset-1',
	muxSignedPlaybackId: 'signed-1',
	muxSignedPlaybackAssetId: 'asset-1',
}

describe('the video a lesson page plays', () => {
	beforeEach(() => {
		mocks.execute.mockImplementation(async (query) => {
			const { sql } = new MySqlDialect().sqlToQuery(query)
			const asked = [...sql.matchAll(/->>'\$\.(\w+)' AS (\w+)/g)]
			return {
				rows: [
					{
						id: 'video-1',
						chapters: null,
						...Object.fromEntries(
							asked.map(([, from, to]) => [to, fields[from!]]),
						),
					},
				],
			}
		})
	})

	it('comes with everything that decides how it is signed', async () => {
		expect(await getLessonVideoPlaybackResource('lesson-1')).toEqual({
			id: 'video-1',
			chapters: null,
			...fields,
		})
	})
})
