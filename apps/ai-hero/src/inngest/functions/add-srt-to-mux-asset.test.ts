import { readFileSync } from 'node:fs'
import { verifyMuxSrtUrl } from '@/lib/mux-srt-signature'
import { afterEach, expect, it, vi } from 'vitest'

import { VIDEO_SRT_READY_EVENT } from '@coursebuilder/core/events/video'
import { courseBuilderCoreFunctions } from '@coursebuilder/server'

import { withSignedMuxSrt } from './add-srt-to-mux-asset'

const config = vi.hoisted(() => ({ NEXTAUTH_SECRET: 'test-only' }))
vi.mock('@/env.mjs', () => ({ env: config }))

const assetUrl = 'https://api.mux.com/video/v1/assets/asset-1'
const old = {
	type: 'text',
	id: 'old',
	name: 'English',
	language_code: 'en-US',
	passthrough: 'English',
	status: 'ready',
}
const other = { ...old, id: 'other', name: 'French', language_code: 'fr' }
const siteRootUrl = 'https://example.test'
const storedId = 'video+1'

function fixture(...statuses: string[]) {
	const sleep = vi.fn()
	const sendEvent = vi.fn()
	const getVideoResource = vi
		.fn()
		.mockResolvedValue({ id: storedId, muxAssetId: 'asset-1' })
	const asset = { status: 'ready', missing: false }
	const requests: string[] = []
	let uploaded: { url: string; name: string } | undefined
	const fetch = vi.fn(async (url: string, options: RequestInit) => {
		const method = options.method ?? 'GET'
		requests.push(`${method} ${url}`)
		if (method === 'DELETE') return new Response(null, { status: 204 })
		if (method === 'POST') {
			uploaded = JSON.parse(String(options.body))
			if (statuses[0] === 'rejected') return new Response(null, { status: 400 })
			return Response.json({ data: { id: 'new', status: 'preparing' } })
		}
		if (asset.missing) return new Response(null, { status: 404 })
		const tracks = [other, old]
		if (uploaded)
			tracks.push({
				...old,
				name: uploaded.name,
				id: 'new',
				status: statuses.shift() ?? 'preparing',
			})
		return Response.json({
			data: { id: 'asset-1', status: asset.status, tracks },
		})
	})
	vi.stubGlobal('fetch', fetch)
	const functions = courseBuilderCoreFunctions.map(withSignedMuxSrt)
	const replaced = functions.filter(
		(fn, i) => fn !== courseBuilderCoreFunctions[i],
	)
	expect(replaced).toHaveLength(1)
	const [upload] = replaced
	if (!upload) throw new Error('Missing SRT override')
	expect(upload.config.id).toBe('add-srt-mux-asset')
	expect(upload.trigger.event).toBe(VIDEO_SRT_READY_EVENT)
	const run = () =>
		upload.handler({
			siteRootUrl,
			event: {
				name: VIDEO_SRT_READY_EVENT,
				data: { videoResourceId: 'different-event-id' },
			},
			db: { getVideoResource },
			step: {
				run: (name: string, run: () => Promise<unknown>) => {
					expect(name).toMatch(/^srt-v2-/)
					return run()
				},
				sleep,
				sendEvent,
			},
		})
	return {
		run,
		requests,
		sleep,
		sendEvent,
		asset,
		getVideoResource,
		uploaded: () => uploaded,
	}
}

afterEach(() => {
	config.NEXTAUTH_SECRET = 'test-only'
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

it('signs the loaded ID, not the event ID, and retires only the old English track after readiness', async () => {
	vi.useFakeTimers()
	const { run, requests, uploaded } = fixture('preparing', 'ready')
	await run()
	expect(requests).toEqual([
		`GET ${assetUrl}`,
		`POST ${assetUrl}/tracks`,
		`GET ${assetUrl}`,
		`GET ${assetUrl}`,
		`DELETE ${assetUrl}/tracks/old`,
	])
	const track = uploaded()
	if (!track) throw new Error('Missing uploaded track')
	expect(track.name).not.toBe(old.name)
	const url = new URL(track.url)
	expect(url.origin).toBe(siteRootUrl)
	expect(url.pathname).toBe('/api/coursebuilder/srt/internal')
	expect(url.searchParams.get('videoResourceId')).toBe(storedId)
	expect(verifyMuxSrtUrl(url)).toBe(true)
	vi.advanceTimersByTime(24 * 60 * 60 * 1000)
	expect(verifyMuxSrtUrl(url)).toBe(false)
})

it('registers the replacement instead of also registering the package uploader', () => {
	const source = readFileSync(
		new URL('../inngest.config.ts', import.meta.url),
		'utf8',
	)
	expect(source).toContain(
		'const coreFunctions = courseBuilderCoreFunctions.map(withSignedMuxSrt)',
	)
	expect(source).toMatch(
		/const allFunctions = \[\s*\.\.\.coreFunctions\.map\(\(\{ config, trigger, handler \}\) =>\s*inngest\.createFunction\(/,
	)
	expect(source.match(/courseBuilderCoreFunctions\.map/g)).toHaveLength(1)
})

it('skips a video without a Mux asset', async () => {
	const { run, getVideoResource, requests } = fixture()
	getVideoResource.mockResolvedValue({ id: storedId })
	await run()
	expect(requests).toEqual([])
})

it.each(['missing', 'errored', 'unsigned'])(
	'fails without mutating tracks: %s',
	async (reason) => {
		const { run, requests, asset } = fixture()
		if (reason === 'missing') asset.missing = true
		if (reason === 'errored') asset.status = 'errored'
		if (reason === 'unsigned') config.NEXTAUTH_SECRET = ''
		await expect(run()).rejects.toThrow(/not found|errored state|Cannot sign/)
		expect(requests).toEqual([`GET ${assetUrl}`])
	},
)

it('requeues an asset that is not ready yet', async () => {
	const { run, requests, asset, sleep, sendEvent } = fixture()
	asset.status = 'preparing'
	await run()
	expect(requests).toEqual([`GET ${assetUrl}`])
	expect(sleep).toHaveBeenCalledWith('srt-v2-wait-for-asset', 20_000)
	expect(sendEvent).toHaveBeenCalledWith('srt-v2-requeue', {
		name: VIDEO_SRT_READY_EVENT,
		data: { videoResourceId: 'different-event-id' },
	})
})

it('keeps existing tracks when Mux rejects the add', async () => {
	const { run, requests } = fixture('rejected')
	await expect(run()).rejects.toThrow(/400/)
	expect(requests).toEqual([`GET ${assetUrl}`, `POST ${assetUrl}/tracks`])
})

it('deletes only the failed replacement and fails the run', async () => {
	const { run, requests } = fixture('errored')
	await expect(run()).rejects.toThrow(/errored/)
	expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual([
		`DELETE ${assetUrl}/tracks/new`,
	])
})

it('fails after a bounded wait without deleting either track', async () => {
	const { run, requests, sleep } = fixture()
	await expect(run()).rejects.toThrow(/timed out/)
	expect(sleep.mock.calls.length).toBeLessThanOrEqual(12)
	expect(requests.some((r) => r.startsWith('DELETE'))).toBe(false)
})
