import { createRequire } from 'node:module'
import { dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The file that joins and stacks the letters of a name on a certificate, seen
 * from this folder. By its real path, because its folder in `node_modules` is a
 * link, and Vercel packs no files from behind a link.
 */
export const letterShaper = relative(
	dirname(fileURLToPath(import.meta.url)),
	createRequire(import.meta.url).resolve('harfbuzzjs/hb.wasm'),
)

/**
 * Next can't see that these routes read the file. The keys are patterns, in
 * which `[slug]` would mean a single letter.
 */
export const certificateFiles = {
	'/api/certificates': [letterShaper],
	'/certificates/*/og': [letterShaper],
}
