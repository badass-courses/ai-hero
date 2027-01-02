import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { letterShaper } from '../../../certificate-files-config.mjs'

// For tests: what `next.config.mjs` puts into a build.
process.env.LETTER_SHAPER = letterShaper

// Noto Sans Arabic with the letters of "محمد علي" only.
const font = readFileSync(join(__dirname, 'noto-sans-arabic-subset.ttf'))
export const FONT_URL = 'https://fonts.gstatic.com/s/notosansarabic/subset.ttf'
export const CSS = `src: url(${FONT_URL}) format('truetype');`

export const answer = (body: string | Buffer, status = 200) => ({
	ok: status < 400,
	status,
	text: async () => body.toString(),
	arrayBuffer: async () => new Uint8Array(Buffer.from(body)).buffer,
})

/** For tests: a font that only says what signs it holds. */
export const fontWith = (signs: string) => {
	const codes = Array.from(new Set(signs), (sign) => sign.codePointAt(0)!).sort(
		(a, b) => a - b,
	)
	const maxp = Buffer.alloc(8)
	maxp.writeUInt32BE(0x5000, 0)
	maxp.writeUInt16BE(codes.length + 1, 4)
	const cmap = Buffer.alloc(28 + 12 * codes.length)
	cmap.writeUInt16BE(1, 2) // one table: platform 3, encoding 10, at byte 12
	cmap.writeUInt16BE(3, 4)
	cmap.writeUInt16BE(10, 6)
	cmap.writeUInt32BE(12, 8)
	cmap.writeUInt16BE(12, 12) // format 12: from sign, to sign, glyph
	cmap.writeUInt32BE(16 + 12 * codes.length, 16)
	cmap.writeUInt32BE(codes.length, 24)
	codes.forEach((code, index) => {
		cmap.writeUInt32BE(code, 28 + 12 * index)
		cmap.writeUInt32BE(code, 32 + 12 * index)
		cmap.writeUInt32BE(index + 1, 36 + 12 * index)
	})
	const head = Buffer.alloc(44)
	head.writeUInt32BE(0x10000, 0)
	head.writeUInt16BE(2, 4)
	const tables = [
		{ name: 'cmap', table: cmap, at: 44 },
		{ name: 'maxp', table: maxp, at: 44 + cmap.length },
	]
	tables.forEach(({ name, table, at }, index) => {
		head.write(name, 12 + 16 * index)
		head.writeUInt32BE(at, 20 + 16 * index)
		head.writeUInt32BE(table.length, 24 + 16 * index)
	})
	return Buffer.concat([head, cmap, maxp])
}

const EXTRA_FONT = /^Noto Sans( (JP|SC|TC|HK|KR|Symbols|Symbols 2|Math))?$/
// What some of them lack.
const LACKS: Record<string, string> = {
	'Noto Sans JP': '们嘅咗',
	'Noto Sans SC': '嘅咗',
	'Noto Sans TC': '咗',
	'Noto Sans Symbols': '★\u2189',
	'Noto Sans': '\u1ab0\u2189Ⅷ①ↁ\uf8ff',
}

/** For tests: a `fetch` that has Google's fonts, in two steps like the real one, and emoji. */
export const fakeGoogleFonts = async (url: string) => {
	if (url.startsWith('https://cdn.jsdelivr.net/')) return answer('<svg/>')
	const { searchParams } = new URL(url)
	const family = searchParams.get('family') ?? ''
	const letters = searchParams.get('text') ?? ''
	// The stretch sign isn't in our Arabic font.
	if (EXTRA_FONT.test(family) || (family && letters.includes('ـ'))) {
		const has = Array.from(letters).filter((l) => !LACKS[family]?.includes(l))
		return answer(
			`src: url(https://fonts.gstatic.com/l/font?text=${encodeURIComponent(
				has.join(''),
			)}) format('truetype');`,
		)
	}
	if (url === FONT_URL) return answer(font)
	return letters && !family ? answer(fontWith(letters)) : answer(CSS)
}
