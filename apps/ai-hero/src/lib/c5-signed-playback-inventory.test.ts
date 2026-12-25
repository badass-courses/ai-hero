import { describe, expect, it } from 'vitest'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import {
	c5SignedPlaybackInventoryQuery,
	hasCurrentSignedId,
	unchangedSinceInventory,
} from './c5-signed-playback-inventory'

describe('C5 inventory scope', () => {
	it('binds only the pilot cohort and excludes free, public, and deleted branches', () => {
		const query = new MySqlDialect().sqlToQuery(c5SignedPlaybackInventoryQuery())
		expect(query.sql).toContain('AS signedPlaybackAssetId')
		expect(query.params).toEqual(['cohort-xdy1m'])
		expect(query.sql).toContain("AND type = 'cohort' AND deletedAt IS NULL")
		expect(query.sql).toContain("COALESCE(edge.metadata->>'$.tier', '') <> 'free'")
		expect(query.sql).toContain("COALESCE(child.fields->>'$.visibility', '') <> 'public'")
		expect(query.sql).toContain('edge.deletedAt IS NULL')
		expect(query.sql).toContain('child.deletedAt IS NULL')
		expect(query.sql).toContain('tree.depth < 8')
		expect(query.sql).toContain('tree.lessonId IS NOT NULL AND tree.workshopId IS NOT NULL')
	})
})

const row = {
	resourceId: 'video-1',
	lessonId: 'lesson-1',
	workshopId: 'workshop-1',
	assetId: 'asset-now',
	publicPlaybackId: 'public-1',
	signedPlaybackId: 'signed-1',
	signedPlaybackAssetId: 'asset-now',
}

describe('one asset, one signed id', () => {
	it('counts a signed id only for the asset the video has now', () => {
		expect(hasCurrentSignedId(row)).toBe(true)
		expect(
			hasCurrentSignedId({ ...row, signedPlaybackAssetId: 'asset-old' }),
		).toBe(false)
		expect(hasCurrentSignedId({ ...row, signedPlaybackId: null })).toBe(false)
	})

	it('writes only to a video that still has everything the inventory read', () => {
		const { sql, params } = new MySqlDialect().sqlToQuery(
			unchangedSinceInventory({ ...row, signedPlaybackAssetId: null })!,
		)
		expect(params).toEqual([
			'video-1',
			'videoResource',
			'asset-now',
			'signed-1',
			'',
		])
		expect(sql).toContain('`deletedAt` is null')
		expect(sql).toMatch(/->>'\$\.muxAssetId' = \?/)
		expect(sql).toMatch(/muxSignedPlaybackId', ''\) = \?/)
		expect(sql).toMatch(/muxSignedPlaybackAssetId', ''\) = \?/)
	})
})
