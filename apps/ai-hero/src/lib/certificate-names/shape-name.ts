import bidiFactory from 'bidi-js'
import hbjs from 'harfbuzzjs/hbjs.js'
import { failedWith, FinalError, keepTrying } from './keep-trying'

/**
 * All scripts that Google has a font for, except those that the picture library
 * can draw. It can't join or stack letters, it only knows left to right, and it
 * has no font for most of them.
 */
const SCRIPTS = `
	Adlam Ahom Anatolian_Hieroglyphs Arabic Armenian Avestan Balinese Bamum
	Bassa_Vah Batak Bengali Bhaiksuki Brahmi Buginese Buhid Canadian_Aboriginal
	Carian Caucasian_Albanian Chakma Cham Cherokee Chorasmian Coptic Cuneiform
	Cypriot Cypro_Minoan Deseret Devanagari Dives_Akuru Dogra Duployan
	Egyptian_Hieroglyphs Elbasan Elymaic Ethiopic Georgian Glagolitic Gothic
	Grantha Gujarati Gunjala_Gondi Gurmukhi Hanifi_Rohingya Hanunoo Hatran
	Hebrew Imperial_Aramaic Inscriptional_Pahlavi Inscriptional_Parthian
	Javanese Kaithi Kannada Kawi Kayah_Li Kharoshthi Khitan_Small_Script Khmer
	Khojki Khudawadi Lao Lepcha Limbu Linear_A Linear_B Lisu Lycian Lydian
	Mahajani Makasar Malayalam Mandaic Manichaean Marchen Masaram_Gondi
	Medefaidrin Meetei_Mayek Mende_Kikakui Meroitic_Cursive Meroitic_Hieroglyphs
	Miao Modi Mongolian Mro Multani Myanmar Nabataean Nag_Mundari Nandinagari
	New_Tai_Lue Newa Nko Nushu Nyiakeng_Puachue_Hmong Ogham Ol_Chiki
	Old_Hungarian Old_Italic Old_North_Arabian Old_Permic Old_Persian
	Old_Sogdian Old_South_Arabian Old_Turkic Old_Uyghur Oriya Osage Osmanya
	Pahawh_Hmong Palmyrene Pau_Cin_Hau Phags_Pa Phoenician Psalter_Pahlavi
	Rejang Runic Samaritan Saurashtra Sharada Shavian Siddham SignWriting
	Sinhala Sogdian Sora_Sompeng Soyombo Sundanese Syloti_Nagri Syriac Tagalog
	Tagbanwa Tai_Le Tai_Tham Tai_Viet Takri Tamil Tangsa Tangut Telugu Thaana
	Thai Tibetan Tifinagh Tirhuta Toto Ugaritic Vai Vithkuqi Wancho Warang_Citi
	Yezidi Yi Zanabazar_Square
`
	.trim()
	.split(/\s+/)
/** The others are called after their script: Noto Sans Old Italic. */
const OTHER_NAMES: Record<string, string> = {
	Ahom: 'Noto Serif Ahom',
	Dives_Akuru: 'Noto Serif Dives Akuru',
	Dogra: 'Noto Serif Dogra',
	Khitan_Small_Script: 'Noto Serif Khitan Small Script',
	Makasar: 'Noto Serif Makasar',
	Meroitic_Cursive: 'Noto Sans Meroitic',
	Meroitic_Hieroglyphs: 'Noto Sans Meroitic',
	Nko: 'Noto Sans NKo',
	Nyiakeng_Puachue_Hmong: 'Noto Serif NP Hmong',
	Old_Uyghur: 'Noto Serif Old Uyghur',
	Phags_Pa: 'Noto Sans PhagsPa',
	Tangut: 'Noto Serif Tangut',
	Tibetan: 'Noto Serif Tibetan',
	Toto: 'Noto Serif Toto',
	Yezidi: 'Noto Serif Yezidi',
}
const fontFor = (script: string) =>
	OTHER_NAMES[script] ?? `Noto Sans ${script.replace(/_/g, ' ')}`

const scripts = SCRIPTS.map((script) => ({
	script,
	hasLetter: new RegExp(`\\p{Script=${script}}`, 'u'),
	// Also the marks and digits it shares with others.
	uses: new RegExp(`\\p{Script_Extensions=${script}}`, 'u'),
}))
/** Spaces, accents and invisible characters go with the letter before them. */
const followsItsLetter = new RegExp('^[\\s\\p{M}\\p{Cf}]$', 'u')
const RIGHT_TO_LEFT = new RegExp(
	'[\\u{10800}-\\u{10fff}\\u{1e800}-\\u{1efff}]',
	'gu',
)
const directionMarks = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

export type LoadHarfbuzz = () => Promise<WebAssembly.Module>

type Run = { text: string; level: number; script: string | null }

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
	const textOf = new Map<string, string>()
	for (const { script, text } of runs) {
		if (script) textOf.set(script, (textOf.get(script) || '') + text)
	}
	const fontData = await Promise.all(
		Array.from(textOf, async ([script, text]) => ({
			script,
			data: await keepTrying((signal) =>
				fetchFont(fontFor(script), text, signal),
			),
		})),
	)

	// A fresh one each time: it reserves 65 MB, and goes with the request.
	const hb = hbjs(new WebAssembly.Instance(await loadHarfbuzz()))
	const fonts = new Map(
		fontData.map(({ script, data }) => {
			const face = hb.createFace(hb.createBlob(data), 0)
			const signs = new Set(face.collectUnicodes())
			return [script, { font: hb.createFont(face), upem: face.upem, signs }]
		}),
	)

	const missing: string[] = []
	const shaped = runs.map(({ text, level, script }) => {
		const shaper = script && fonts.get(script)
		if (!shaper) return { text }

		const { font, upem, signs } = shaper
		const buffer = hb.createBuffer()
		buffer.addText(text)
		buffer.guessSegmentProperties()
		buffer.setDirection(level % 2 ? 'rtl' : 'ltr')
		hb.shape(font, buffer)

		let width = 0
		const glyphs = []
		for (const { g, ax, dx, dy } of buffer.json()) {
			// The font doesn't have it, so leave it out.
			if (g === 0) {
				missing.push(
					...Array.from(text).filter(
						(sign) => !signs.has(sign.codePointAt(0)!),
					),
				)
				continue
			}
			const d = font.glyphToPath(g)
			if (d) {
				glyphs.push({ d, x: width + dx / upem, y: dy / upem, scale: 1 / upem })
			}
			width += ax / upem
		}
		return { width, glyphs }
	})
	logMissing(missing)
	return shaped
}

/** The numbers of the signs, in an order that doesn't tell the name. */
export const logMissing = (signs: string[]) => {
	if (!signs.length) return
	const numbers = Array.from(new Set(signs))
		.sort()
		.map((sign) => `U+${sign.codePointAt(0)!.toString(16).toUpperCase()}`)
	console.warn(
		`Certificate without signs that no font has: ${numbers.join(' ')}`,
	)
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
	// It takes the halves of an emoji for Latin letters, so show it a sign. And a
	// Hebrew letter for one that's also written from right to left.
	const { levels } = bidi.getEmbeddingLevels(
		name
			.replace(RIGHT_TO_LEFT, '\u05d0\u05d0')
			.replace(/[\ud800-\udfff]/g, '\u263a'),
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

const uses = (script: string | null, char: string) =>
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

/** The first bytes of every font that says it is "truetype". */
const FONT_START = '\0\x01\0\0'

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
	const data = await font.arrayBuffer()
	// A server in trouble can also answer 200 with an error page. Without this
	// check, every letter of the name would count as one that no font has.
	const start = String.fromCharCode(...new Uint8Array(data.slice(0, 4)))
	if (start !== FONT_START) throw new Error(failure)
	return data
}
