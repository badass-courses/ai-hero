import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const src = fileURLToPath(new URL('../../', import.meta.url))
const read = (path: string) => readFileSync(join(src, path), 'utf8')

it('opts in exactly the enumerated server-rendered newsletter and list placements', () => {
	const app = join(src, 'app')
	const placements = readdirSync(app, { recursive: true, encoding: 'utf8' })
		.filter((path) => path.endsWith('.tsx'))
		.filter((path) =>
			read(join('app', path)).includes(
				'inlineSurvey={await signupSurveyAvailableOnServer()}',
			),
		)
		.sort()
	expect(placements).toEqual(
		[
			'(content)/[post]/page.tsx',
			'(content)/ai-coding-dictionary/[slug]/page.tsx',
			'(content)/ai-coding-dictionary/page.tsx',
			'(content)/lists/[slug]/_components/list-closing-newsletter.tsx',
			'(email-list)/newsletter/page.tsx',
			'learn/page.tsx',
		].sort(),
	)
	const clientPropSites = readdirSync(src, {
		recursive: true,
		encoding: 'utf8',
	})
		.filter((path) => path.endsWith('.tsx') && !path.endsWith('.test.tsx'))
		.filter((path) => /^\s*inlineSurvey(?:=|\s*$)/m.test(read(path)))
		.sort()
	expect(clientPropSites).toEqual(
		[
			...placements.map((path) => join('app', path)),
			'app/(content)/[post]/_components/post-closing-newsletter.tsx',
			'app/(content)/_components/post-newsletter-form.tsx',
			'app/(content)/_components/post-related-newsletter.tsx',
			'app/(content)/lists/[slug]/_components/list-newsletter-form.tsx',
			'app/learn/_components/map-page.tsx',
			'components/primary-newsletter-cta.tsx',
		].sort(),
	)
	expect(read('components/primary-newsletter-cta.tsx')).toContain(
		'inlineSurvey = false',
	)
	expect(read('components/primary-newsletter-cta.tsx')).toContain(
		'inlineSurvey={inlineSurvey && !onSuccess}',
	)
})
