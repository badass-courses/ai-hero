import { keepTrying } from './keep-trying'

/** The same emoji as the picture library. */
const PICTURES =
	'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/'

/** A digit is only an emoji with its keycap. */
const EMOJI = new RegExp('[#*\\d]\\ufe0f?\\u20e3|(?![#*\\d])\\p{Emoji}', 'u')
/** Emoji that the certificates' own font has as a sign. */
const SIGN = /^[©®™]$/

/** The text in pieces. A picture is null when there is none of this emoji. */
export type Piece = { text: string } | { picture: string | null }

/**
 * Takes the emoji out of a text and fetches their pictures. The picture library
 * can do that too, but it asks only once, and it takes any answer for a picture.
 */
export async function splitEmoji(text: string): Promise<Piece[]> {
	const pictures = new Map<string, Promise<string | null>>()
	const pieces: (string | Promise<string | null>)[] = []
	for (const { segment } of Array.from(new Intl.Segmenter().segment(text))) {
		const last = pieces.length - 1
		if (EMOJI.test(segment) && !SIGN.test(segment)) {
			const picture = pictures.get(segment) ?? fetchEmoji(segment)
			pictures.set(segment, picture)
			pieces.push(picture)
		} else if (typeof pieces[last] === 'string') {
			pieces[last] += segment
		} else {
			pieces.push(segment)
		}
	}
	return Promise.all(
		pieces.map(async (piece) =>
			typeof piece === 'string' ? { text: piece } : { picture: await piece },
		),
	)
}

const fetchEmoji = (emoji: string) =>
	keepTrying(async (signal) => {
		const response = await fetch(`${PICTURES}${fileName(emoji)}.svg`, {
			signal,
		})
		// Newer than these pictures.
		if (response.status === 404) return null
		const picture = await response.text()
		if (!response.ok || !picture.startsWith('<svg')) {
			throw new Error('Could not get the picture of an emoji')
		}
		return `data:image/svg+xml;base64,${btoa(picture)}`
	})

const fileName = (emoji: string) =>
	Array.from(
		emoji.includes('\u200d') ? emoji : emoji.replace(/\ufe0f/g, ''),
		(sign) => sign.codePointAt(0)!.toString(16),
	).join('-')
