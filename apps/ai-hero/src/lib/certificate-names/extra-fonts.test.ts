import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import hbjs from 'harfbuzzjs/hbjs.js'
import { beforeEach, expect, it, vi } from 'vitest'

import { extraFonts, HAVE } from './extra-fonts'
import { fakeGoogleFonts } from './fake-google-fonts'
import { loadHarfbuzz as load } from './load-harfbuzz'

const loadHarfbuzz = vi.fn(load)
const fetchMock = vi.fn(fakeGoogleFonts)
beforeEach(() => {
	loadHarfbuzz.mockClear()
	fetchMock.mockReset().mockImplementation(fakeGoogleFonts)
	vi.stubGlobal('fetch', fetchMock)
	return () => vi.unstubAllGlobals()
})

const familiesFor = async (name: string) =>
	(await extraFonts(name, loadHarfbuzz)).map((font) => font.name)
/** Which font was asked for which signs. */
const asked = () =>
	fetchMock.mock.calls
		.map(([address]) => new URL(String(address)))
		.filter(({ host }) => host === 'fonts.googleapis.com')
		.map(({ searchParams }) => [
			searchParams.get('family'),
			searchParams.get('text')!.trim(),
		])

it.each([
	'Ada Lovelace',
	"Łukasz Żółć-O'Neil “Q”",
	'Zoe\u0308',
	'A\u200bB\u00adC',
	'José 👩🏽‍💻 🇳🇱 1️⃣ ❤️',
	'محمد علي',
	'राहुल',
	'',
])('needs no font for %p', async (name) => {
	expect(await familiesFor(name)).toEqual([])
	expect(fetchMock).not.toHaveBeenCalled()
	expect(loadHarfbuzz).not.toHaveBeenCalled()
})

it.each([
	['Дмитрий', ['Noto Sans']],
	['Γιώργος', ['Noto Sans']],
	['Nguyễn', ['Noto Sans']],
	['王小明', ['Noto Sans JP']],
	['山田 さくら', ['Noto Sans JP']],
	['\u3000', ['Noto Sans JP']],
	['김민준', ['Noto Sans KR']],
	['𝓙𝓸𝓮', ['Noto Sans Math']],
	['Ada ♫', ['Noto Sans Symbols']],
	['علي Иван', ['Noto Sans']],
])('gets a font for %p', async (name, families) => {
	expect(await familiesFor(name)).toEqual(families)
})

it('asks the next font for what the last one lacks', async () => {
	expect(await familiesFor('王们嘅 Ada')).toEqual([
		'Noto Sans JP',
		'Noto Sans SC',
		'Noto Sans TC',
	])
	expect(asked()).toEqual([
		['Noto Sans JP', '们嘅王'],
		['Noto Sans SC', '们嘅'],
		['Noto Sans TC', '嘅'],
	])
	fetchMock.mockClear()
	expect(await familiesFor('★')).toEqual(['Noto Sans Symbols 2'])
})

it('tries again when it gets no answer', async () => {
	fetchMock.mockRejectedValueOnce(new Error('ETIMEDOUT'))
	expect(await familiesFor('王小明')).toEqual(['Noto Sans JP'])
	expect(fetchMock).toHaveBeenCalledTimes(3)
})

it('fails for a letter that no font has, but not for an ornament', async () => {
	await expect(familiesFor('Ada ᏣᎳ')).rejects.toThrow('No font has all letters')
	expect(await familiesFor('Ada \uf8ff')).toEqual([])
})

it("counts on nothing that the certificates' own font lacks", async () => {
	const file = readFileSync(
		join(process.cwd(), 'public/fonts/DMSansDisplay-650.ttf'),
	)
	const hb = hbjs(new WebAssembly.Instance(await load()))
	const blob = hb.createBlob(new Uint8Array(file).buffer)
	const signs = new Set(hb.createFace(blob, 0).collectUnicodes())
	const unseen = new RegExp('\\p{C}|\\p{Variation_Selector}|\\u20e3', 'u')
	const lacking = Array.from({ length: 0xffff }, (_, code) => code).filter(
		(code) => {
			const sign = String.fromCodePoint(code)
			return HAVE.test(sign) && !unseen.test(sign) && !signs.has(code)
		},
	)
	expect(signs.size).toBeGreaterThan(300)
	expect(lacking).toEqual([])
})
