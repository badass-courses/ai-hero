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
	(await extraFonts(name, loadHarfbuzz)).map(({ name }, index) => {
		// The picture library takes only one font of each name.
		expect(name).toMatch(new RegExp(` ${index}$`))
		return name.slice(0, name.lastIndexOf(' '))
	})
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
	'Vũ Nghĩa Məmməd Ţurcanu Ẽmi',
	'Vu\u0303',
	'A\u200bB\u00adC',
	'José 👩🏽‍💻 🇳🇱 1️⃣ ❤️',
	'محمد علي',
	'राहुल',
	'ᏣᎳᎩ 𑘦𑘻𑘚𑘲',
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
	['ـAdaـ', ['Noto Sans Arabic']],
	['Ada Ⅷ', ['Noto Sans Symbols']],
	['①Ada ↁ', ['Noto Sans Symbols']],
	['★Ⅷ', ['Noto Sans Symbols 2', 'Noto Sans Symbols']],
	['ㄅㄆㄇ', ['Noto Sans JP']],
])('gets a font for %p', async (name, families) => {
	expect(await familiesFor(name)).toEqual(families)
})

it('asks the next font for what the last one lacks', async () => {
	expect(await familiesFor('王们嘅咗 Ada')).toEqual([
		'Noto Sans JP',
		'Noto Sans SC',
		'Noto Sans TC',
		'Noto Sans HK',
	])
	expect(asked()).toEqual([
		['Noto Sans JP', '们咗嘅王'],
		['Noto Sans SC', '们咗嘅'],
		['Noto Sans TC', '咗嘅'],
		['Noto Sans HK', '咗'],
	])
	fetchMock.mockClear()
	expect(await familiesFor('★')).toEqual(['Noto Sans Symbols 2'])
})

it('tries again when it gets no answer', async () => {
	fetchMock.mockRejectedValueOnce(new Error('ETIMEDOUT'))
	expect(await familiesFor('王小明')).toEqual(['Noto Sans JP'])
	expect(fetchMock).toHaveBeenCalledTimes(3)
})

it('asks for an accent together with its letter', async () => {
	await familiesFor('Ива\u0301н')
	expect(asked()).toEqual([['Noto Sans', '\u0301Иавн']])
	fetchMock.mockClear()
	// There is one sign for this letter and its accent.
	await familiesFor('Νι\u0301κος')
	expect(asked()).toEqual([['Noto Sans', 'Νίκος'.split('').sort().join('')]])
})

it('leaves out what no font has, and logs the number of the sign', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	expect(await familiesFor('Ada\uf8ff \u2189\u1ab0')).toEqual([])
	expect(warn.mock.calls).toEqual([
		['Certificate without signs that no font has: U+1AB0 U+2189 U+F8FF'],
	])
	warn.mockClear()
	expect(await familiesFor('王')).toHaveLength(1)
	expect(warn).not.toHaveBeenCalled()
	warn.mockRestore()
})

it("knows every sign in the certificates' own font, and no other", async () => {
	const file = readFileSync(
		join(process.cwd(), 'public/fonts/DMSansDisplay-650.ttf'),
	)
	const hb = hbjs(new WebAssembly.Instance(await load()))
	const blob = hb.createBlob(new Uint8Array(file).buffer)
	const signs = new Set(hb.createFace(blob, 0).collectUnicodes())
	const unseen = new RegExp('\\p{C}|\\p{Variation_Selector}|\\u20e3', 'u')
	const visible = Array.from({ length: 0xffff }, (_, code) => code).filter(
		(code) => !unseen.test(String.fromCodePoint(code)),
	)
	const has = visible.filter((code) => signs.has(code))
	expect(has.length).toBeGreaterThan(300)
	expect(
		visible.filter((code) => HAVE.test(String.fromCodePoint(code))),
	).toEqual(has)
})
