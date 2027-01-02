import hbjs from 'harfbuzzjs/hbjs.js'
import { keepTrying } from './keep-trying'
import {
	fetchFont,
	joinAccents,
	textToLeave,
	type LoadHarfbuzz,
} from './shape-name'

/** All signs in the certificates' own font, and signs that nobody sees. */
export const HAVE = new RegExp(
	'[ -~\\u00a0-\\u00ac\\u00ae-\\u0107\\u010a-\\u011b\\u011e-\\u0123' +
		'\\u0126-\\u0133\\u0136\\u0137\\u0139-\\u0148\\u014a-\\u015b' +
		'\\u015e-\\u0165\\u0168-\\u017e\\u018f\\u0192\\u01fc\\u01fd' +
		'\\u0218-\\u021b\\u0237\\u0259\\u02c6\\u02c7\\u02d8-\\u02dd' +
		'\\u0300-\\u0304\\u0306-\\u0308\\u030a-\\u030c\\u0312' +
		'\\u0326-\\u0328\\u1e80-\\u1e85\\u1e9e\\u1ebc\\u1ebd\\u1ef2\\u1ef3' +
		'\\u1ef8\\u1ef9\\u2013\\u2014\\u2018-\\u201a\\u201c-\\u201e' +
		'\\u2020-\\u2022\\u2026\\u2030\\u2039\\u203a\\u2044\\u2074\\u20a8' +
		'\\u20ac\\u20b9\\u20ba\\u20bd\\u2113\\u2122\\u2126\\u212e' +
		'\\u2190-\\u2199\\u2202\\u2206\\u220f\\u2211\\u2212\\u2215\\u221a' +
		'\\u221e\\u222b\\u2248\\u2260\\u2264\\u2265\\u25ca\\ufb01\\ufb02' +
		'\\p{Cc}\\p{Cf}\\p{Cs}\\p{Variation_Selector}\\u20e3]',
	'u',
)
/** The picture library draws these from pictures, and fails without them. */
const EMOJI = new RegExp('\\p{Emoji}', 'u')
const LETTER = new RegExp('[\\p{L}\\p{M}\\p{N}]', 'u')

const CHINESE = new RegExp('[\\p{scx=Han}\\p{scx=Bopo}]', 'u')
const SYMBOL = new RegExp('\\p{S}', 'u')
const SHARING = [
	'Thai',
	'Bengali',
	'Arabic',
	'Tamil',
	'Malayalam',
	'Hebrew',
	'Telugu',
	'Devanagari',
	'Kannada',
]
/** Where to look for a sign, in the order of the picture library. */
const FONTS: [family: string, mayHave: RegExp][] = [
	[
		'Noto Sans JP',
		new RegExp(
			'[\\p{scx=Hira}\\p{scx=Kana}\\p{scx=Han}\\p{scx=Bopo}\\u3000\\uff00-\\uffef]',
			'u',
		),
	],
	['Noto Sans SC', CHINESE],
	['Noto Sans TC', CHINESE],
	['Noto Sans HK', CHINESE],
	['Noto Sans KR', new RegExp('\\p{scx=Hang}', 'u')],
	['Noto Sans Symbols', SYMBOL],
	['Noto Sans Symbols 2', SYMBOL],
	['Noto Sans Math', new RegExp('\\p{Math}', 'u')],
	// For what these scripts share with others. Their letters are drawn elsewhere.
	...SHARING.map((script): [string, RegExp] => [
		`Noto Sans ${script}`,
		new RegExp(`\\p{scx=${script}}`, 'u'),
	]),
	['Noto Sans', new RegExp('', 'u')],
	// Like Ⅷ and ①.
	['Noto Sans Symbols', new RegExp('[\\p{Nl}\\p{No}]', 'u')],
]

/**
 * Fonts for the signs of a name that the certificate's own fonts lack. The
 * picture library would fetch them too, but only once, and it leaves the signs
 * out when that fails.
 */
export async function extraFonts(name: string, loadHarfbuzz: LoadHarfbuzz) {
	const fonts: {
		name: string
		data: ArrayBuffer
		weight: 400
		style: 'normal'
	}[] = []
	const text = textToLeave(joinAccents(name))
	let missing = Array.from(new Set(text)).filter(
		(sign) => !HAVE.test(sign) && !EMOJI.test(sign),
	)
	if (!missing.length) return fonts
	const letters = Array.from(
		new Intl.Segmenter().segment(text),
		({ segment }) => segment,
	)

	const hb = hbjs(new WebAssembly.Instance(await loadHarfbuzz()))
	for (const [family, mayHave] of FONTS) {
		const wanted = missing.filter((sign) => mayHave.test(sign))
		if (!wanted.length) continue
		// With their accents, which only sit right when they're from the same font.
		const whole = letters
			.filter((letter) => wanted.some((sign) => letter.includes(sign)))
			.join('')
		const data = await keepTrying((signal) => fetchFont(family, whole, signal))
		// Google leaves out what the font lacks, without a word.
		const signs = new Set(
			hb.createFace(hb.createBlob(data), 0).collectUnicodes(),
		)
		const found = wanted.filter((sign) => signs.has(sign.codePointAt(0)!))
		if (!found.length) continue
		fonts.push({
			// The picture library takes only one font of each name.
			name: `${family} ${fonts.length}`,
			data,
			weight: 400,
			style: 'normal',
		})
		missing = missing.filter((sign) => !found.includes(sign))
	}
	// A logo or an ornament may stay out, a part of the name may not.
	if (missing.some((sign) => LETTER.test(sign))) {
		throw new Error('No font has all letters of this name')
	}
	return fonts
}
