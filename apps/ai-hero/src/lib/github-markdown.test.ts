import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const githubMocks = vi.hoisted(() => ({
	getContent: vi.fn(),
}))

vi.mock('@octokit/rest', () => ({
	Octokit: class {
		rest = {
			repos: {
				getContent: githubMocks.getContent,
			},
		}
	},
}))

import { fetchGithubMarkdownFile, parseGithubSource } from './github-markdown'

const ref = {
	owner: 'mattpocock',
	repo: 'dictionary-of-ai-coding',
	path: 'README.md',
	ref: 'abc123',
}

describe('parseGithubSource', () => {
	it.each([
		[
			'https://github.com/mattpocock/skills/blob/main/docs/engineering/tdd.md',
			'docs/engineering/tdd.md',
		],
		[
			'https://raw.githubusercontent.com/MattPocock/Skills/main/README.md',
			'README.md',
		],
		['mattpocock/skills/docs/productivity/grill-me.md', 'docs/productivity/grill-me.md'],
		['mattpocock/sandcastle/docs/guide/intro.md', 'docs/guide/intro.md'],
	])('accepts %s', (source, path) => {
		expect(parseGithubSource(source)).toMatchObject({ ref: 'main', path })
	})

	it.each([
		'https://github.com/someone/private/blob/main/README.md',
		'https://raw.githubusercontent.com/someone/private/main/README.md',
		'someone/private/README.md',
		'https://github.com/mattpocock/private/blob/main/README.md',
		'mattpocock/skills-private/README.md',
	])('refuses a repo off the list: %s', (source) => {
		expect(parseGithubSource(source)).toBeNull()
	})

	it.each([
		'mattpocock/skills/../../someone/private/main/README.md',
		'mattpocock/skills/docs/./README.md',
		'https://github.com/mattpocock/skills/blob/main/..%2F..%2F..%2Fsomeone/private/main/README.md',
		'https://github.com/mattpocock/skills/blob/main/..%5C..%5Csomeone/README.md',
		'https://github.com/mattpocock/skills/blob/main%2F..%2F..%2F..%2Fsomeone%2Fprivate/main/README.md',
		'https://github.com/mattpocock%2Fskills/x/blob/main/README.md',
	])('refuses a path that climbs out of an allowed repo: %s', (source) => {
		expect(parseGithubSource(source)).toBeNull()
	})
})

describe('fetchGithubMarkdownFile', () => {
	beforeEach(() => {
		githubMocks.getContent.mockReset()
	})

	afterEach(() => {
		vi.unstubAllGlobals()
	})

	it('reads a public file from the raw host without touching the GitHub API', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(new Response('# Dictionary', { status: 200 }))
		const signal = new AbortController().signal
		vi.stubGlobal('fetch', fetchMock)

		const markdown = await fetchGithubMarkdownFile({
			...ref,
			transport: 'raw-only',
			revalidate: 3600,
			tags: ['ai-coding-dictionary'],
			signal,
		})

		expect(markdown).toBe('# Dictionary')
		expect(githubMocks.getContent).not.toHaveBeenCalled()
		expect(fetchMock).toHaveBeenCalledWith(
			'https://raw.githubusercontent.com/mattpocock/dictionary-of-ai-coding/abc123/README.md',
			{
				next: {
					revalidate: 3600,
					tags: ['ai-coding-dictionary'],
				},
				signal,
			},
		)
	})

	it('uses the raw host for anonymous GitHub markdown sources', async () => {
		githubMocks.getContent.mockRejectedValue({ status: 403 })
		const fetchMock = vi
			.fn()
			.mockResolvedValue(new Response('# Fallback', { status: 200 }))
		vi.stubGlobal('fetch', fetchMock)

		await expect(fetchGithubMarkdownFile(ref)).resolves.toBe('# Fallback')
		expect(githubMocks.getContent).not.toHaveBeenCalled()
		expect(fetchMock).toHaveBeenCalledOnce()
	})
})
