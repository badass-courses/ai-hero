import { readdirSync, readFileSync } from 'node:fs'
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match'
import { describe, expect, it } from 'vitest'

import config from '../next.config.mjs'

/** The headers Next sets for a plain request; a later rule wins. */
async function configured(path: string) {
	const sent = new Headers()
	for (const rule of (await config.headers?.()) ?? []) {
		const match = getPathMatch(rule.source, { strict: true })
		if (('has' in rule && rule.has) || !match(path)) continue
		for (const { key, value } of rule.headers) sent.set(key, value)
	}
	return {
		policy: sent.get('content-security-policy'),
		frame: sent.get('x-frame-options'),
	}
}

describe('who may frame our pages', () => {
	it.each([
		'/',
		'/posts',
		'/some-post',
		'/cohorts/some-cohort',
		'/workshops/some-workshop/some-lesson',
		'/admin/analytics',
		'/api/coursebuilder/session',
		'/team-quote',
		'/team-quote/printer',
		'/oauth/token',
	])('only our own pages for %s', async (path) => {
		expect(await configured(path)).toEqual({
			policy: "frame-ancestors 'self'",
			frame: 'SAMEORIGIN',
		})
	})

	it.each(['/oauth/authorize', '/oauth/authorize/consent'])(
		'nobody for %s',
		async (path) => {
			expect(await configured(path)).toEqual({
				policy: "frame-ancestors 'none'",
				frame: 'DENY',
			})
		},
	)
})

// Next drops a route's own Content-Security-Policy when next.config sets one for
// the same path. A route that sends its own must be left out of the general rule.
describe('routes that send their own policy', () => {
	const own = {
		'app/api/analytics/youtube-auth/route.ts': '/api/analytics/youtube-auth',
		'lib/team-invoice/print-team-quote.ts': '/team-quote/print',
	}

	it('are all listed here', () => {
		const files = readdirSync(import.meta.dirname, {
			recursive: true,
			encoding: 'utf8',
		}).filter(
			(file) =>
				/\.(ts|tsx|mjs)$/.test(file) &&
				!/\.test\.tsx?$/.test(file) &&
				/content-security-policy/i.test(
					// A sandboxed srcDoc's meta policy is not an HTTP response header.
					readFileSync(`${import.meta.dirname}/${file}`, 'utf8').replace(
						/<meta\s+http-equiv=["']Content-Security-Policy["']/gi,
						'',
					),
				),
		)
		expect(files.sort()).toEqual(Object.keys(own).sort())
	})

	it.each(Object.entries(own))('%s keeps it', async (file, path) => {
		expect(await configured(path)).toEqual({ policy: null, frame: 'DENY' })
		expect(readFileSync(`${import.meta.dirname}/${file}`, 'utf8')).toContain(
			"frame-ancestors 'none'",
		)
	})
})
