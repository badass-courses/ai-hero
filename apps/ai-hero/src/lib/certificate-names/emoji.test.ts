import { beforeEach, expect, it, vi } from 'vitest'

import { splitEmoji } from './emoji'

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>'
const PICTURE = `data:image/svg+xml;base64,${btoa(SVG)}`
const answer = (body: string, status = 200) => ({
	ok: status < 400,
	status,
	text: async () => body,
})
const fetchMock = vi.fn()
beforeEach(() => {
	fetchMock.mockReset().mockResolvedValue(answer(SVG))
	vi.stubGlobal('fetch', fetchMock)
	return () => vi.unstubAllGlobals()
})

it.each(['Ada Lovelace #1', '王小明 ★', 'Ada™ © ®', '5\u0301', ''])(
	'finds no emoji in %p',
	async (text) => {
		expect(await splitEmoji(text)).toEqual(text ? [{ text }] : [])
		expect(fetchMock).not.toHaveBeenCalled()
	},
)

it('puts a picture in the place of each emoji', async () => {
	expect(await splitEmoji('❤️ Ada 🎉🎉 B')).toEqual([
		{ picture: PICTURE },
		{ text: ' Ada ' },
		{ picture: PICTURE },
		{ picture: PICTURE },
		{ text: ' B' },
	])
	// The same emoji is fetched once.
	expect(fetchMock).toHaveBeenCalledTimes(2)
})

it.each([
	['❤️', '2764'],
	['👍🏿', '1f44d-1f3ff'],
	['👩‍❤️‍👩', '1f469-200d-2764-fe0f-200d-1f469'],
	['🇳🇱', '1f1f3-1f1f1'],
	['1️⃣', '31-20e3'],
	['™️', '2122'],
])('asks for the picture of %s', async (emoji, file) => {
	expect(await splitEmoji(emoji)).toEqual([{ picture: PICTURE }])
	expect(fetchMock).toHaveBeenCalledWith(
		`https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/${file}.svg`,
		{ signal: expect.any(AbortSignal) },
	)
})

it('leaves an emoji out when there is no picture of it', async () => {
	fetchMock.mockResolvedValue(answer('Not found', 404))
	expect(await splitEmoji('Ada 🎉')).toEqual([
		{ text: 'Ada ' },
		{ picture: null },
	])
	expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('asks again until it gets a picture', async () => {
	fetchMock
		.mockRejectedValueOnce(new Error('ETIMEDOUT'))
		.mockResolvedValueOnce(answer(SVG, 503))
		.mockResolvedValueOnce(answer('<html>Busy</html>'))
	expect(await splitEmoji('🎉')).toEqual([{ picture: PICTURE }])
	expect(fetchMock).toHaveBeenCalledTimes(4)
})

it('fails when it gets none in time', async () => {
	vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
	for (const bad of [answer(SVG, 503), answer('<html>Busy</html>')]) {
		fetchMock.mockResolvedValue(bad)
		await expect(splitEmoji('🎉')).rejects.toThrow('picture of an emoji')
	}
	vi.restoreAllMocks()
})
