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

it('draws emoji as pictures, and leaves their room when there is none', async () => {
	const draw = async (name: string) =>
		renderToStaticMarkup(
			<>
				{await drawableName(name, { color: 'white', size: 50, maxWidth: 700 })}
			</>,
		)
	expect(await draw(' Ada  🎉 B')).toBe(
		'<div style="display:flex;font-size:50px;line-height:1">' +
			'<span>Ada\u00a0</span>' +
			`<img src="data:image/svg+xml;base64,${btoa(
				'<svg/>',
			)}" width="50" height="50"/>` +
			'<span>\u00a0B</span></div>',
	)
	expect(await draw('محمد 🎉')).toMatch(/^<div [^>]*><img .*<svg /)
	vi.mocked(fetch).mockResolvedValue(new Response('Not found', { status: 404 }))
	expect(await draw('🎉')).toContain(
		'<div style="width:50px;height:50px"></div>',
	)
})
