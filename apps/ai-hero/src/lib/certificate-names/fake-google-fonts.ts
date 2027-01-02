import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { letterShaper } from '../../../certificate-files-config.mjs'

// For tests: what `next.config.mjs` puts into a build.
process.env.LETTER_SHAPER = letterShaper

// Noto Sans Arabic with the letters of "محمد علي" only.
const font = readFileSync(join(__dirname, 'noto-sans-arabic-subset.ttf'))
export const FONT_URL = 'https://fonts.gstatic.com/s/notosansarabic/subset.ttf'
export const CSS = `src: url(${FONT_URL}) format('truetype');`

export const answer = (body: string | Buffer, ok = true) => ({
	ok,
	text: async () => body.toString(),
	arrayBuffer: async () => new Uint8Array(Buffer.from(body)).buffer,
})

/** For tests: a `fetch` that has this one font, in two steps like Google. */
export const fakeGoogleFonts = async (url: string) =>
	url === FONT_URL ? answer(font) : answer(CSS)
