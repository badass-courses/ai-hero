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
		vi.useRealTimers()
		vi.unstubAllGlobals()
	})

	describe('raw host retries', () => {
		const raw = { ...ref, transport: 'raw-only' as const, revalidate: 3600 }
		const request = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
		beforeEach(() => {
			vi.useFakeTimers()
			vi.stubGlobal('fetch', request.mockReset())
		})

		it('recovers from a 503 without reusing the render-memoized response', async () => {
			request
				.mockResolvedValueOnce(new Response(null, { status: 503 }))
				.mockResolvedValueOnce(new Response('recovered'))
			const result = fetchGithubMarkdownFile(raw)
			await vi.advanceTimersByTimeAsync(499)
			expect(request).toHaveBeenCalledOnce()
			await vi.advanceTimersByTimeAsync(101)
			await expect(result).resolves.toBe('recovered')
			expect(request.mock.calls[1]?.[1]).toMatchObject({
				keepalive: true,
				next: { revalidate: 3600 },
			})
		})

		it('stops after three 503s with the original message and status', async () => {
			request.mockImplementation(
				async () => new Response(null, { status: 503 }),
			)
			const result = expect(fetchGithubMarkdownFile(raw)).rejects.toMatchObject(
				{
					message: `Failed to fetch ${ref.owner}/${ref.repo}/${ref.path} fallback: 503`,
					status: 503,
				},
			)
			await vi.advanceTimersByTimeAsync(2499)
			expect(request).toHaveBeenCalledTimes(2)
			await vi.runAllTimersAsync()
			await result
			expect(request).toHaveBeenCalledTimes(3)
		})

		it.each([400, 403, 404])('fails immediately for %i', async (status) => {
			request.mockResolvedValue(new Response(null, { status }))
			await expect(fetchGithubMarkdownFile(raw)).rejects.toMatchObject({
				status,
			})
			expect(request).toHaveBeenCalledOnce()
		})

		it('does not start a request for an already aborted signal', async () => {
			const signal = AbortSignal.abort()
			await expect(fetchGithubMarkdownFile({ ...raw, signal })).rejects.toBe(
				signal.reason,
			)
			expect(request).not.toHaveBeenCalled()
		})

		it('aborts a wait immediately without another request', async () => {
			const controller = new AbortController()
			request.mockResolvedValue(new Response(null, { status: 503 }))
			const result = fetchGithubMarkdownFile({
				...raw,
				signal: controller.signal,
			})
			await vi.advanceTimersByTimeAsync(100)
			controller.abort()
			await expect(result).rejects.toBe(controller.signal.reason)
			expect(vi.getTimerCount()).toBe(0)
			expect(request).toHaveBeenCalledOnce()
		})

		it('honors Retry-After seconds and caps HTTP dates at five seconds', async () => {
			vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
			request
				.mockResolvedValueOnce(
					new Response(null, { status: 429, headers: { 'Retry-After': '3' } }),
				)
				.mockResolvedValueOnce(
					new Response(null, {
						status: 502,
						headers: { 'Retry-After': 'Thu, 01 Jan 2026 00:01:00 GMT' },
					}),
				)
				.mockResolvedValueOnce(new Response('ok'))
			const result = fetchGithubMarkdownFile(raw)
			await vi.advanceTimersByTimeAsync(2999)
			expect(request).toHaveBeenCalledOnce()
			await vi.advanceTimersByTimeAsync(5000)
			expect(request).toHaveBeenCalledTimes(2)
			await vi.advanceTimersByTimeAsync(1)
			await expect(result).resolves.toBe('ok')
		})

		it('preserves the last network error', async () => {
			const last = new TypeError('connection lost')
			request
				.mockRejectedValueOnce(new TypeError('offline'))
				.mockRejectedValue(last)
			const result = expect(fetchGithubMarkdownFile(raw)).rejects.toBe(last)
			await vi.runAllTimersAsync()
			await result
			expect(request).toHaveBeenCalledTimes(3)
		})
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
