import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'

import { drawableName } from './drawable-name'
import { fakeGoogleFonts } from './fake-google-fonts'

beforeEach(() => {
	vi.stubGlobal('fetch', vi.fn(fakeGoogleFonts))
	return () => vi.unstubAllGlobals()
})

/** The size of the letters, and how wide the name is at that size. */
const measure = async (
	name: string,
	options: { size: number; maxWidth: number },
) => {
	const markup = renderToStaticMarkup(
		<>{await drawableName(name, { color: 'white', ...options })}</>,
	)
	const size = Number(markup.match(/font-size:([\d.]+)px/)?.[1])
	const width = Number(markup.match(/<svg width="([\d.]+)"/)?.[1])
	return { size, width: width - 1.2 * size }
}
const LONG = Array(12).fill('محمد علي').join(' ')

it.each([
	{ size: 50, maxWidth: 700 },
	{ size: 72, maxWidth: 930 },
])(
	'has the size and the width that a picture asks for: %j',
	async (options) => {
		expect((await measure('محمد علي', options)).size).toBe(options.size)
		const long = await measure(LONG, options)
		expect(long.size).toBeLessThan(options.size)
		expect(long.width).toBeCloseTo(options.maxWidth)
	},
)

it('leaves a name alone that the picture library can write', async () => {
	await expect(
		drawableName('Ada Lovelace', { color: 'white', size: 50, maxWidth: 700 }),
	).resolves.toBe('Ada Lovelace')
	expect(fetch).not.toHaveBeenCalled()
})
