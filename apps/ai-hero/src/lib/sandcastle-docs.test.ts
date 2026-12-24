import { afterEach, describe, expect, it, vi } from 'vitest'

import {
	getSandcastleDocs,
	parseSandcastleGuide,
	sandcastleRedirect,
} from './sandcastle-docs'

describe('getSandcastleDocs', () => {
	const guides = Array.from({ length: 20 }, (_, i) => `guide-${i}`)
	const toc = {
		start: 'start',
		groups: [{ title: 'Guides', pages: guides }],
		offMenu: ['extra'],
	}
	const expectedPaths = [
		'README.md',
		'docs/guide/toc.json',
		'docs/guide/urls.json',
		...[toc.start, ...guides, ...toc.offMenu].map(
			(slug) => `docs/guide/${slug}.md`,
		),
	]
	const failedPage = 'docs/guide/extra.md'

	function mockFetch(shouldFail = (_path: string) => false, status = 503) {
		const paths: string[] = []
		let inFlight = 0
		let peak = 0
		vi.stubGlobal('fetch', async (url: string) => {
			const path = new URL(url).pathname.slice(
				'/mattpocock/sandcastle/main/'.length,
			)
			paths.push(path)
			inFlight++
			peak = Math.max(peak, inFlight)
			try {
				await new Promise<void>((resolve) => setImmediate(resolve))
				if (shouldFail(path)) return new Response(null, { status })
				if (path === 'docs/guide/toc.json') return Response.json(toc)
				if (path === 'docs/guide/urls.json') return Response.json({})
				return new Response(`# ${path}\n\nPage body.`)
			} finally {
				inFlight--
			}
		})
		return { paths, peak: () => peak, active: () => inFlight }
	}

	afterEach(() => {
		vi.useRealTimers()
		vi.unstubAllGlobals()
	})

	it('fetches at most eight files at a time without dropping any pages', async () => {
		const fetches = mockFetch()
		const docs = await getSandcastleDocs()

		expect(fetches.peak()).toBeLessThanOrEqual(8)
		expect(fetches.paths.toSorted()).toEqual(expectedPaths.toSorted())
		expect(docs.pages.map(({ slug }) => slug)).toEqual([toc.start, ...guides])
		expect(docs.offMenu.map(({ slug }) => slug)).toEqual(toc.offMenu)
	})

	it('shares one fetch per file across concurrent calls but not after success', async () => {
		const fetches = mockFetch()
		const [first, second] = await Promise.all([
			getSandcastleDocs(),
			getSandcastleDocs(),
		])

		expect(second).toBe(first)
		expect(fetches.paths.toSorted()).toEqual(expectedPaths.toSorted())
		await getSandcastleDocs()
		expect(fetches.paths.filter((path) => path === 'README.md')).toHaveLength(2)
	})

	it('rejects when a listed page fails instead of returning partial docs', async () => {
		vi.useFakeTimers()
		const fetches = mockFetch((path) => path === failedPage)
		const failure = expect(getSandcastleDocs()).rejects.toThrow(
			`${failedPage} fallback: 503`,
		)
		await vi.runAllTimersAsync()
		await failure
		expect(fetches.paths.filter((path) => path === failedPage)).toHaveLength(3)
	})

	it('still loads docs when the optional URL moves file fails', async () => {
		vi.useFakeTimers()
		mockFetch((path) => path === 'docs/guide/urls.json')

		const pending = getSandcastleDocs()
		await vi.runAllTimersAsync()
		const docs = await pending

		expect(docs.start?.slug).toBe(toc.start)
		expect(docs.redirects).toEqual({})
	})

	it('drains a failed flight before letting the next call retry', async () => {
		let fail = true
		// A permanent failure stops the queue before a second batch starts.
		const fetches = mockFetch(
			(path) => fail && path === 'docs/guide/start.md',
			404,
		)
		await expect(getSandcastleDocs()).rejects.toThrow(
			'docs/guide/start.md fallback: 404',
		)
		expect(fetches.active()).toBe(0)
		expect(fetches.paths).toHaveLength(3 + 8)
		fail = false

		const docs = await getSandcastleDocs()

		expect(docs.start?.slug).toBe(toc.start)
		expect(fetches.paths.filter((path) => path === 'README.md')).toHaveLength(2)
		expect(fetches.peak()).toBeLessThanOrEqual(8)
	})
})

describe('parseSandcastleGuide', () => {
	const docs = parseSandcastleGuide({
		toc: {
			start: 'getting-started',
			groups: [
				{
					title: 'Guides',
					pages: ['getting-started', 'prompts', 'sandbox-providers'],
				},
			],
		},
		files: {
			'getting-started': `# Getting started

## What is Sandcastle?

A library for agents:

1. You invoke agents with a single \`sandcastle.run()\`.
2. The commits get merged back.

See [dynamic context](./prompts.md#dynamic-context) and [a draft](./draft.md).

## Quick start

\`\`\`bash
npm install
\`\`\`

\`\`\`ts
await run({ agent })
\`\`\`
`,
			prompts: `# Prompts

Prompts are files. They take arguments.

## Dynamic context

Pass a Record<string, string>. See [ADR 0019](../adr/0019-timeout.md), [quick start](./getting-started.md#quick-start), [this section](#dynamic-context) and [the license](../../README.md#license).

Timeouts follow the [timeout ADR][adr].

<details>
<summary>Why a Record?</summary>

Keys are names.

</details>

<div>raw</div>

[adr]: ../adr/0019-timeout.md
`,
			'sandbox-providers': `# Sandbox providers

| Provider | Import path | Type |
| --- | --- | --- |
| Docker | \`@ai-hero/sandcastle/sandboxes/docker\` | Bind-mount |
`,
		},
		readme: '# Sandcastle\n\n## Development\n\nnpm test\n\n## License\n\nMIT\n',
	})
	const page = (slug: string) => docs.pages.find((p) => p.slug === slug)!

	it('orders pages and groups as toc.json lists them, the start page once', () => {
		expect(docs.pages.map((p) => p.href)).toEqual([
			'/sandcastle/getting-started',
			'/sandcastle/prompts',
			'/sandcastle/sandbox-providers',
		])
		expect(docs.start).toMatchObject({
			title: 'Getting started',
			group: 'Start here',
		})
		expect(
			docs.groups.map((group) => [group.title, group.pages.map((p) => p.slug)]),
		).toEqual([['Guides', ['prompts', 'sandbox-providers']]])
	})

	it('takes each title from its # heading and keeps the rest as the body', () => {
		expect(page('prompts').title).toBe('Prompts')
		expect(page('prompts').body).toMatch(/^Prompts are files\./)
		expect(page('prompts').description).toBe('Prompts are files.')
		expect(page('getting-started').body).toMatch(/^## What is Sandcastle\?/)
	})

	it('pulls the landing facts out of the pages', () => {
		expect(docs.lead).toBe('A library for agents.')
		expect(docs.steps).toEqual([
			'You invoke agents with a single `sandcastle.run()`.',
			'The commits get merged back.',
		])
		expect(docs.example).toBe('await run({ agent })')
		expect(docs.providers).toEqual([
			{
				name: 'Docker',
				importPath: '@ai-hero/sandcastle/sandboxes/docker',
				type: 'Bind-mount',
			},
		])
		expect(docs.license).toBe('MIT')
	})

	it('turns links between pages into site links', () => {
		const body = page('prompts').body
		expect(body).toContain(
			'[quick start](/sandcastle/getting-started#quick-start)',
		)
		expect(body).toContain(
			'[this section](/sandcastle/prompts#dynamic-context)',
		)
		expect(page('getting-started').body).toContain(
			'[dynamic context](/sandcastle/prompts#dynamic-context)',
		)
	})

	it('opens other repo files, and unlisted pages, on GitHub', () => {
		const blob = 'https://github.com/mattpocock/sandcastle/blob/main'
		expect(page('prompts').body).toContain(
			`[ADR 0019](${blob}/docs/adr/0019-timeout.md)`,
		)
		expect(page('prompts').body).toContain(
			`[the license](${blob}/README.md#license)`,
		)
		expect(page('getting-started').body).toContain(
			`[a draft](${blob}/docs/guide/draft.md)`,
		)
		expect(page('prompts').body).toContain(
			`[adr]: ${blob}/docs/adr/0019-timeout.md`,
		)
		expect(page('prompts').sourceUrl).toBe(`${blob}/docs/guide/prompts.md`)
	})

	it('escapes JSX-looking text for MDX only', () => {
		expect(page('prompts').body).toContain('Record\\<string, string>')
		expect(page('prompts').markdown).toContain('Record<string, string>')
	})

	it('keeps an aside as a closed <details> block, and escapes other HTML', () => {
		const { body } = page('prompts')
		expect(body).toContain(
			'<details>\n<summary>Why a Record?</summary>\n\nKeys are names.\n\n</details>',
		)
		expect(body).not.toContain('<details open')
		expect(body).toContain('\\<div>raw\\</div>')
	})
})

describe('parseSandcastleGuide folds', () => {
	const fold = (...lines: string[]) =>
		parseSandcastleGuide({
			toc: { start: 'start', groups: [] },
			files: { start: ['# Start', '', ...lines].join('\n') },
			readme: '',
		})
	const docs = fold(
		'```ts',
		'// #region imports',
		"import { run } from '@ai-hero/sandcastle'",
		"import { docker } from '@ai-hero/sandcastle/sandboxes/docker'",
		'// #endregion',
		'',
		'await run({ sandbox: docker() })',
		'```',
	)
	const [page] = docs.pages

	it('turns a #region fold into a collapse annotation, for MDX only', () => {
		expect(page?.body).toContain(
			[
				'// !collapse(1:2) imports',
				"import { run } from '@ai-hero/sandcastle'",
				"import { docker } from '@ai-hero/sandcastle/sandboxes/docker'",
				'',
				'await run({ sandbox: docker() })',
			].join('\n'),
		)
		expect(page?.markdown).toContain('// #region imports')
		expect(page?.markdown).toContain('// #endregion')
	})

	it('folds the landing example the same way', () => {
		expect(docs.example).toBe(
			[
				'// !collapse(1:2) imports',
				"import { run } from '@ai-hero/sandcastle'",
				"import { docker } from '@ai-hero/sandcastle/sandboxes/docker'",
				'',
				'await run({ sandbox: docker() })',
			].join('\n'),
		)
	})

	it('drops an empty fold and leaves an unpaired marker as written', () => {
		const { example } = fold(
			'```ts',
			'// #region nothing',
			'// #endregion',
			'// #region open',
			'run()',
			'```',
		)
		expect(example).toBe(['// #region open', 'run()'].join('\n'))
	})

	it('keeps the indent of a fold inside a list item', () => {
		const [listed] = fold(
			'1. Run it:',
			'',
			'   ```ts',
			'   // #region setup',
			'   const sandbox = docker()',
			'   // #endregion',
			'   await run({ sandbox })',
			'   ```',
		).pages
		expect(listed?.body).toContain(
			[
				'   // !collapse(1:1) setup',
				'   const sandbox = docker()',
				'   await run({ sandbox })',
			].join('\n'),
		)
	})
})

describe('urls.json moves', () => {
	const docs = parseSandcastleGuide({
		toc: { start: 'start', groups: [{ title: 'Learn', pages: ['hooks', 'run'] }] },
		files: {
			start: '# Start\n\nHi.\n',
			hooks: '# Hooks\n\n## Options\n\n## On the host\n\n## Options\n',
			run: '# Run\n\n## Sandbox hooks\n',
		},
		readme: '# Sandcastle\n',
		moves: {
			redirects: { 'lifecycle-hooks': 'hooks' },
			aliases: {
				'hooks#host-hooks': 'hooks#on-the-host',
				'lifecycle-hooks#old-options': 'hooks#options-1',
				'hooks#sandbox-hooks': 'run#sandbox-hooks',
				'lifecycle-hooks#gone': 'hooks',
				'hooks#x" onClick={alert}': 'hooks#options',
			},
		},
	})
	const page = (slug: string) => docs.pages.find((p) => p.slug === slug)!

	it('gives the heading an alias stays on an extra id, in the MDX only', () => {
		const { body, markdown } = page('hooks')
		expect(body).toContain(
			'<span id="host-hooks" aria-hidden="true" className="block scroll-mt-[72px]" />\n\n## On the host',
		)
		expect(body).toContain(
			'<span id="old-options" aria-hidden="true" className="block scroll-mt-[72px]" />\n\n## Options',
		)
		expect(body.indexOf('old-options')).toBeGreaterThan(body.indexOf('On the host'))
		expect(markdown).not.toContain('<span')
	})

	it('skips an alias whose old anchor is not a heading slug', () => {
		expect(page('hooks').body).not.toContain('onClick')
	})

	it('hands the page the aliases that moved elsewhere, to follow', () => {
		expect(page('hooks').aliases).toEqual({
			'sandbox-hooks': '/sandcastle/run#sandbox-hooks',
		})
		expect(page('run').aliases).toEqual({})
	})

	it('redirects a slug that left, and never a page', () => {
		expect(sandcastleRedirect(docs, 'lifecycle-hooks')).toBe('/sandcastle/hooks')
		expect(sandcastleRedirect(docs, 'hooks')).toBeNull()
		expect(sandcastleRedirect(docs, 'nope')).toBeNull()
	})
})

describe('parseSandcastleGuide off-menu pages', () => {
	const docs = parseSandcastleGuide({
		toc: {
			start: 'start',
			groups: [{ title: 'Guides', pages: ['guide-codex'] }],
			offMenu: ['guide-codex-e2b'],
		},
		files: {
			start: '# Start\n\nHi.\n',
			'guide-codex':
				'# Run Sandcastle with Codex\n\n- [E2B](./guide-codex-e2b.md)\n',
			'guide-codex-e2b':
				'# Run Codex on E2B\n\nSee [the Guide](./guide-codex.md).\n',
		},
		readme: '# Sandcastle\n',
	})

	it('keeps them out of the sidebar groups and the reading order', () => {
		expect(docs.pages.map((page) => page.slug)).toEqual([
			'start',
			'guide-codex',
		])
		expect(docs.groups.flatMap((group) => group.pages.map((p) => p.slug))).toEqual(
			['guide-codex'],
		)
	})

	it('renders them as pages, with site links both ways', () => {
		const [page] = docs.offMenu
		expect(page?.slug).toBe('guide-codex-e2b')
		expect(page?.title).toBe('Run Codex on E2B')
		expect(page?.group).toBe('Guides')
		expect(page?.body).toContain('[the Guide](/sandcastle/guide-codex)')
		expect(docs.pages[1]?.body).toContain('[E2B](/sandcastle/guide-codex-e2b)')
	})
})
