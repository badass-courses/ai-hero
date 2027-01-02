import hbjs from 'harfbuzzjs/hbjs.js'
import { keepTrying } from './keep-trying'
import { fetchFont, textToLeave, type LoadHarfbuzz } from './shape-name'

/** Signs in the certificates' own font, and signs that nobody sees. */
export const HAVE = new RegExp(
	'[ -~\\u00a0-\\u0107\\u010a-\\u0113\\u0116-\\u011b\\u011e-\\u0123\\u0126\\u0127' +
		'\\u012a\\u012b\\u012e-\\u0133\\u0136\\u0137\\u0139-\\u013e\\u0141-\\u0148' +
		'\\u014a-\\u014d\\u0150-\\u015b\\u015e-\\u0161\\u0164\\u0165\\u016a-\\u017e' +
		'\\u0218-\\u021b\\u0300-\\u0304\\u0306-\\u0308\\u030a-\\u030c\\u0326-\\u0328' +
		'\\u1e80-\\u1e85\\u1e9e\\u1ef2\\u1ef3\\u2013\\u2014\\u2018-\\u201a' +
		'\\u201c-\\u201e\\u2020-\\u2022\\u2026\\u2039\\u203a\\u20ac\\u2122' +
		'\\p{Cc}\\p{Cf}\\p{Cs}\\p{Variation_Selector}\\u20e3]',
	'u',
)
/** The picture library draws these from pictures, and fails without them. */
const EMOJI = new RegExp('\\p{Emoji}', 'u')
const LETTER = new RegExp('[\\p{L}\\p{M}\\p{N}]', 'u')

const CHINESE = new RegExp('\\p{scx=Han}', 'u')
const SYMBOL = new RegExp('\\p{S}', 'u')
/** Where to look for a sign, in the order of the picture library. */
const FONTS: [family: string, mayHave: RegExp][] = [
	[
		'Noto Sans JP',
		new RegExp(
			'[\\p{scx=Hira}\\p{scx=Kana}\\p{scx=Han}\\u3000\\uff00-\\uffef]',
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
	['Noto Sans', new RegExp('', 'u')],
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
	let missing = Array.from(new Set(textToLeave(name))).filter(
		(sign) => !HAVE.test(sign) && !EMOJI.test(sign),
	)
	if (!missing.length) return fonts

	const hb = hbjs(new WebAssembly.Instance(await loadHarfbuzz()))
	for (const [family, mayHave] of FONTS) {
		const wanted = missing.filter((sign) => mayHave.test(sign))
		if (!wanted.length) continue
		const data = await keepTrying((signal) =>
			fetchFont(family, wanted.join(''), signal),
		)
		// Google leaves out what the font lacks, without a word.
		const signs = new Set(
			hb.createFace(hb.createBlob(data), 0).collectUnicodes(),
		)
		const found = wanted.filter((sign) => signs.has(sign.codePointAt(0)!))
		if (!found.length) continue
		fonts.push({ name: family, data, weight: 400, style: 'normal' })
		missing = missing.filter((sign) => !found.includes(sign))
	}
	// A logo or an ornament may stay out, a part of the name may not.
	if (missing.some((sign) => LETTER.test(sign))) {
		throw new Error('No font has all letters of this name')
	}
	return fonts
}
