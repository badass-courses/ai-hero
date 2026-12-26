import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, it } from 'vitest'

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * A page whose address says too much uses `strict-origin`: the next page learns
 * our domain and no path. `no-referrer` hides the path as well, but it stays in
 * force when the reader clicks on to other pages, and every form there is then
 * sent without its origin. Next refuses such a form when it is sent before the
 * page's script has loaded.
 */
it('no page takes the origin away from the forms after it', () => {
	const pages = execFileSync(
		'git',
		['ls-files', '--', 'app/**/page.tsx', 'app/**/layout.tsx'],
		{ cwd: src, encoding: 'utf8' },
	)
		.split('\n')
		.filter(Boolean)
	const policies = pages.flatMap((page) =>
		[
			...readFileSync(path.join(src, page), 'utf8').matchAll(
				/\breferrer:\s*['"]([\w-]+)['"]/g,
			),
		].map(([, policy]) => `${page}: ${policy}`),
	)
	expect(policies.length).toBeGreaterThanOrEqual(5)
	expect(policies.filter((entry) => entry.endsWith(' no-referrer'))).toEqual([])
})
