import { beforeEach, expect, it, vi } from 'vitest'

import { answer, CSS, fakeGoogleFonts, FONT_URL } from './fake-google-fonts'
import { loadHarfbuzz as load } from './load-harfbuzz'
import { joinAccents, shapeName, type ShapedRun } from './shape-name'

const loadHarfbuzz = vi.fn(load)
const fetchMock = vi.fn()

beforeEach(() => {
	loadHarfbuzz.mockClear()
	fetchMock.mockReset().mockImplementation(fakeGoogleFonts)
	vi.stubGlobal('fetch', fetchMock)
	return () => vi.unstubAllGlobals()
})

const shape = (name: string) => shapeName(name, loadHarfbuzz)
const glyphsOf = (run?: ShapedRun) => (run && 'glyphs' in run ? run.glyphs : [])
const order = (runs: ShapedRun[] | null) =>
	runs?.map((run) => ('text' in run ? run.text : glyphsOf(run).length))

it.each([
	'Ada Lovelace',
	'Łukasz Żółć',
	'Nguyễn Thị Hương',
	'Дмитрий Иванов',
	'Γιώργος',
	'王小明',
	'さくら',
	'김민준',
	'Ada 👩‍💻',
	'',
])('leaves %j to the picture library', async (name) => {
	await expect(shape(name)).resolves.toBeNull()
	expect(fetchMock).not.toHaveBeenCalled()
	expect(loadHarfbuzz).not.toHaveBeenCalled()
})

it('joins Arabic letters and writes them from right to left', async () => {
	const [word] = (await shape('محمد'))!
	const letters = await Promise.all(
		['م', 'ح', 'م', 'د'].map(async (letter) => (await shape(letter))![0]),
	)
	const alone = letters.map((letter) => glyphsOf(letter)[0]?.d)
	const joined = glyphsOf(word)

	expect(joined).toHaveLength(4)
	for (const { d } of joined) expect(alone).not.toContain(d)
	// Joined, the two م look the same again, and the first is the last drawn.
	expect(joined[3]?.d).not.toBe(joined[0]?.d)
	expect(joined.map(({ x }) => x)).toEqual(
		joined.map(({ x }) => x).sort((a, b) => a - b),
	)
	const [pair] = (await shape('مد'))!
	expect(glyphsOf(pair)[1]?.d).toBe(joined[3]?.d)
	expect(glyphsOf(pair)[0]?.d).toBe(joined[0]?.d)
})

it('asks for one font with all the letters of a script', async () => {
	await shape('محمد Ali علي')
	const [css, ...others] = fetchMock.mock.calls.map(([url]) => url)
	expect(others).toEqual([FONT_URL])
	const { origin, searchParams } = new URL(css)
	expect(origin).toBe('https://fonts.googleapis.com')
	expect(searchParams.get('family')).toBe('Noto Sans Arabic')
	expect(new Set(searchParams.get('text'))).toEqual(new Set('محمد علي'))
})

it('asks for the letters in a fixed order, so the address is not the name', async () => {
	const requestFor = async (name: string) => {
		fetchMock.mockClear()
		await shape(name)
		const [url, { headers }] = fetchMock.mock.calls[0] as unknown as [
			string,
			{ headers: object },
		]
		return {
			params: Object.fromEntries(new URL(url).searchParams),
			headers: Object.keys(headers),
		}
	}
	const request = await requestFor('محمد علي')
	expect(request).toEqual({
		params: { family: 'Noto Sans Arabic', text: ' حدعلمي' },
		headers: ['User-Agent'],
	})
	// The same letters in another order, and more often.
	expect(await requestFor('علي محمد')).toEqual(request)
	expect(await requestFor('محمد علي علي')).toEqual(request)
})

it.each([
	// The base direction is that of the first letter.
	['Ali علي 7', ['Ali ', '7', 4]],
	['علي Ali 7', ['Ali 7', 4]],
	['علي (Ali)', ['(', 'Ali', ')', 4]],
	['Ali (علي)', ['Ali (', 4, ')']],
	// Two runs of one direction keep their places next to each other.
	['علي-محمد', [4, '-', 4]],
	// Emoji stay whole, and direction marks are not letters.
	['👍🏽 علي', [4, ' 👍🏽']],
	['علي 👩‍💻👍🏽', ['👍🏽👩‍💻', 4]],
	['\u200fعلي\u200f', [4]],
	['\u200eAli\u200e علي', ['Ali ', 4]],
	// Adlam is beyond the first 65,536 signs. This font has none of its letters.
	['(Ali) 𞤀𞤁', ['(Ali) ', 0]],
	['𞤀𞤁 (Ali)', ['(', 'Ali', ')', 0]],
])('puts the pieces of %j in the order they are read', async (name, pieces) => {
	const count = order(await shape(name))
	expect(count).toEqual(pieces)
})

it('tries a font again, within the time limit', async () => {
	const limit = new AbortController().signal
	const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit)
	fetchMock.mockRejectedValueOnce(new Error('ETIMEDOUT'))
	expect(order(await shape('علي'))).toEqual([4])
	expect(fetchMock.mock.calls.map(([, { signal }]) => signal)).toEqual(
		Array(3).fill(limit),
	)
	timeout.mockRestore()
})

it('leaves out what the font lacks, and logs the number of the sign', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	expect(order(await shape('گعلي'))).toEqual([4])
	expect(warn.mock.calls).toEqual([
		['Certificate without signs that no font has: U+6AF'],
	])
	warn.mockClear()
	await shape('علي')
	expect(warn).not.toHaveBeenCalled()
	warn.mockRestore()
})

it.each([
	['ᏣᎳᎩ', 'Noto Sans Cherokee'],
	['𑘦𑘻𑘚𑘲', 'Noto Sans Modi'],
	['𓃙', 'Noto Sans Egyptian Hieroglyphs'],
	['ߒߞߏ', 'Noto Sans NKo'],
	['བཀྲ', 'Noto Serif Tibetan'],
])('asks for the font of the script of %j', async (name, family) => {
	vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
	await shape(name)
	const { searchParams } = new URL(fetchMock.mock.calls[0][0])
	expect(searchParams.get('family')).toBe(family)
})

it('fails when the whole font is missing', async () => {
	// One request for the list, one for the font, and no more.
	const asked = async (...answers: [string, number][]) => {
		fetchMock.mockReset()
		for (const [body, status] of answers) {
			fetchMock.mockResolvedValueOnce(answer(body, status))
		}
		await expect(shape('علي')).rejects.toThrow('Could not get Noto Sans Arabic')
		return fetchMock.mock.calls.length
	}
	expect(await asked(['Not found', 404])).toBe(1)
	expect(await asked(['no font in here', 200])).toBe(1)
	expect(await asked([CSS, 200], ['Not found', 404])).toBe(2)
})

it.each(['<html>Sorry</html>', ''])(
	'asks again when Google sends %j as the font',
	async (body) => {
		fetchMock
			.mockResolvedValueOnce(answer(CSS))
			.mockResolvedValueOnce(answer(body))
		expect(order(await shape('علي'))).toEqual([4])
		expect(fetchMock).toHaveBeenCalledTimes(4)
	},
)

it('asks again when Google is busy', async () => {
	fetchMock
		.mockResolvedValueOnce(answer('Busy', 503))
		.mockResolvedValueOnce(answer(CSS))
		.mockResolvedValueOnce(answer('Busy', 503))
	expect(order(await shape('علي'))).toEqual([4])
	expect(fetchMock).toHaveBeenCalledTimes(5)
})

it.each([
	['Zoe\u0308', 'Zo\u00eb'],
	['Νι\u0301κος', 'Ν\u03afκος'],
	['и\u0306', '\u0439'],
	['e\u0302\u0303', '\u1ec5'],
	['\u1100\u1175\u11b7', '\uae40'],
	// No single sign for it.
	['Ива\u0301н', 'Ива\u0301н'],
	// These are only other forms of 塚 and Å, and the name may need this one.
	['\ufa10', '\ufa10'],
	['\u212b', '\u212b'],
])('joins the accents of %j', (name, joined) => {
	expect(joinAccents(name)).toBe(joined)
})
