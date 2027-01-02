import bidiFactory from 'bidi-js'
import hbjs from 'harfbuzzjs/hbjs.js'
import { failedWith, FinalError, keepTrying } from './keep-trying'

/**
 * Scripts that the picture library draws wrongly or not at all: it can't join
 * or stack letters and it only knows left to right. All others stay with it.
 */
const FONTS = {
	Arabic: 'Noto Sans Arabic',
	Hebrew: 'Noto Sans Hebrew',
	Syriac: 'Noto Sans Syriac',
	Thaana: 'Noto Sans Thaana',
	Devanagari: 'Noto Sans Devanagari',
	Bengali: 'Noto Sans Bengali',
	Gurmukhi: 'Noto Sans Gurmukhi',
	Gujarati: 'Noto Sans Gujarati',
	Oriya: 'Noto Sans Oriya',
	Tamil: 'Noto Sans Tamil',
	Telugu: 'Noto Sans Telugu',
	Kannada: 'Noto Sans Kannada',
	Malayalam: 'Noto Sans Malayalam',
	Sinhala: 'Noto Sans Sinhala',
	Thai: 'Noto Sans Thai',
	Lao: 'Noto Sans Lao',
	Khmer: 'Noto Sans Khmer',
	Myanmar: 'Noto Sans Myanmar',
	Tibetan: 'Noto Serif Tibetan',
	Georgian: 'Noto Sans Georgian',
	Armenian: 'Noto Sans Armenian',
	Ethiopic: 'Noto Sans Ethiopic',
}
type Script = keyof typeof FONTS

const scripts = (Object.keys(FONTS) as Script[]).map((script) => ({
	script,
	hasLetter: new RegExp(`\\p{Script=${script}}`, 'u'),
	// Also the marks and digits it shares with others.
	uses: new RegExp(`\\p{Script_Extensions=${script}}`, 'u'),
}))
/** Spaces, accents and invisible characters go with the letter before them. */
const followsItsLetter = new RegExp('^[\\s\\p{M}\\p{Cf}]$', 'u')
const directionMarks = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

export type LoadHarfbuzz = () => Promise<WebAssembly.Module>

type Run = { text: string; level: number; script: Script | null }

/** Sizes are in em. `glyphs` are outlines with y pointing up. */
export type ShapedRun =
	| { text: string }
	| {
			width: number
			glyphs: { d: string; x: number; y: number; scale: number }[]
	  }

/**
 * The name in pieces, from left to right as they're drawn. Null when the
 * picture library can draw the whole name itself.
 */
export async function shapeName(
	name: string,
	loadHarfbuzz: LoadHarfbuzz,
): Promise<ShapedRun[] | null> {
	if (!scripts.some(({ hasLetter }) => hasLetter.test(name))) return null

	const runs = inDrawingOrder(splitRuns(name.trim().replace(/\s+/g, ' ')))
	const textOf = new Map<Script, string>()
	for (const { script, text } of runs) {
		if (script) textOf.set(script, (textOf.get(script) || '') + text)
	}
	const fontData = await Promise.all(
		Array.from(textOf, async ([script, text]) => ({
			script,
			data: await keepTrying((signal) =>
				fetchFont(FONTS[script], text, signal),
			),
		})),
	)

	// A fresh one each time: it reserves 65 MB, and goes with the request.
	const hb = hbjs(new WebAssembly.Instance(await loadHarfbuzz()))
	const fonts = new Map(
		fontData.map(({ script, data }) => {
			const face = hb.createFace(hb.createBlob(data), 0)
			return [script, { font: hb.createFont(face), upem: face.upem }]
		}),
	)

	return runs.map(({ text, level, script }) => {
		const shaper = script && fonts.get(script)
		if (!shaper) return { text }

		const { font, upem } = shaper
		const buffer = hb.createBuffer()
		buffer.addText(text)
		buffer.guessSegmentProperties()
		buffer.setDirection(level % 2 ? 'rtl' : 'ltr')
		hb.shape(font, buffer)

		let width = 0
		const glyphs = []
		for (const { g, ax, dx, dy } of buffer.json()) {
			if (g === 0) throw new Error(`${FONTS[script]} lacks a letter`)
			const d = font.glyphToPath(g)
			if (d) {
				glyphs.push({ d, x: width + dx / upem, y: dy / upem, scale: 1 / upem })
			}
			width += ax / upem
		}
		return { width, glyphs }
	})
}

/**
 * One sign for a letter and its accents, and for the parts of a Korean letter,
 * where there is one: the picture library would draw them side by side.
 */
export const joinAccents = (name: string) =>
	name.replace(
		new RegExp(
			'[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}]\\p{M}+|[\\u1100-\\u11ff]+',
			'gu',
		),
		(letter) => letter.normalize('NFC'),
	)

/** What `shapeName` leaves to the picture library. */
export const textToLeave = (name: string) =>
	splitRuns(name)
		.map(({ text, script }) => (script ? '' : text))
		.join('')

function splitRuns(name: string) {
	const bidi = bidiFactory()
	// It takes the halves of an emoji for Latin letters, so show it a sign.
	const { levels } = bidi.getEmbeddingLevels(
		name.replace(/[\ud800-\udfff]/g, '\u263a'),
	)
	const runs: Run[] = []
	let index = 0

	for (const char of Array.from(name)) {
		const level = levels[index] ?? 0
		index += char.length
		const last = runs[runs.length - 1]
		const script =
			last && (followsItsLetter.test(char) || uses(last.script, char))
				? last.script
				: (scripts.find(({ hasLetter }) => hasLetter.test(char))?.script ??
					null)

		if (last && last.level === level && last.script === script) {
			last.text += char
		} else {
			runs.push({ text: char, level, script })
		}
	}

	return runs
		.map((run) => {
			if (run.script) return run
			const text = run.text.replace(directionMarks, '')
			if (run.level % 2 === 0) return { ...run, text }
			// The picture library draws from left to right, so turn this around.
			return {
				...run,
				text: Array.from(new Intl.Segmenter().segment(text))
					.reverse()
					.map(({ segment }) => bidi.getMirroredCharacter(segment) || segment)
					.join(''),
			}
		})
		.filter(({ text }) => text)
}

const uses = (script: Script | null, char: string) =>
	!!scripts.find((known) => known.script === script)?.uses.test(char)

/** Rule L2 of the Unicode Bidirectional Algorithm, on whole runs. */
function inDrawingOrder(runs: Run[]) {
	const ordered = runs.slice()
	for (
		let level = Math.max(0, ...runs.map((run) => run.level));
		level;
		level--
	) {
		for (let start = 0; start < ordered.length; start++) {
			let end = start
			while ((ordered[end]?.level ?? -1) >= level) end++
			ordered.splice(start, end - start, ...ordered.slice(start, end).reverse())
			start = Math.max(start, end - 1)
		}
	}
	return ordered
}

/** The same source as the picture library's own extra fonts. */
export async function fetchFont(
	family: string,
	text: string,
	signal: AbortSignal,
) {
	// The font needs each letter once. In this order nobody can read the name.
	const letters = Array.from(new Set(text + ' '))
		.sort()
		.join('')
	const css = await fetch(
		`https://fonts.googleapis.com/css2?family=${encodeURIComponent(
			family,
		)}&text=${encodeURIComponent(letters)}`,
		{
			signal,
			headers: {
				// A browser this old gets a font we can read.
				'User-Agent':
					'Mozilla/5.0 (Macintosh; U; Intel Mac OS X 10_6_8; de-at) AppleWebKit/533.21.1 (KHTML, like Gecko) Version/5.0.5 Safari/533.21.1',
			},
		},
	)
	const failure = `Could not get ${family}`
	if (!css.ok) throw failedWith(css.status, failure)
	const url = (await css.text()).match(
		/src: url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\) format\('truetype'\)/,
	)?.[1]
	if (!url) throw new FinalError(failure)
	const font = await fetch(url, { signal })
	if (!font.ok) throw failedWith(font.status, failure)
	return font.arrayBuffer()
}
