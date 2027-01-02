import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

let harfbuzz: Promise<WebAssembly.Module> | undefined

/**
 * The letter shaper. `certificate-files-config.mjs` says where the file is, and
 * packs it with every route that uses this.
 */
export const loadHarfbuzz = () =>
	(harfbuzz ??= readFile(
		join(process.cwd(), process.env.LETTER_SHAPER as string),
	).then((bytes) => WebAssembly.compile(new Uint8Array(bytes))))
