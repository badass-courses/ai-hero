import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

import config from '../../../next.config.mjs'
import { loadHarfbuzz } from './load-harfbuzz'

const shaper = config.env?.LETTER_SHAPER ?? ''

beforeEach(() => {
	// Like a build, which puts this into the code.
	vi.stubEnv('LETTER_SHAPER', shaper)
	return () => vi.unstubAllEnvs()
})

// A route without this file works for most names, and a pattern that matches
// nothing is not an error for Next.
it.each(['/api/certificates', '/certificates/*/og'])(
	'packs the letter shaper with %s',
	(route) => {
		expect(config.outputFileTracingIncludes?.[route]).toContain(shaper)
	},
)

it('reads the letter shaper by its real path, not through a link', async () => {
	const file = join(process.cwd(), shaper)
	expect(file).toMatch(/hb\.wasm$/)
	expect(realpathSync(file)).toBe(file)
	await expect(loadHarfbuzz()).resolves.toBeInstanceOf(WebAssembly.Module)
})
