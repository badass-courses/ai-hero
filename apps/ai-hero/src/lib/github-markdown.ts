import {
	githubSourceAuthMode,
	githubSourceOctokit,
	isGithubSourceDegradableError,
	readGithubSource,
} from '@/lib/github-source-resilience'

/**
 * Shared GitHub markdown reader. It normally fetches through the GitHub
 * contents API and falls back to the raw host when the API can't serve usable
 * content. Public read paths can select the raw host directly so an expected
 * API rate limit never becomes a runtime error first.
 *
 * Used by both the AI coding dictionary and the github-sourced post sync.
 */

export type GithubMarkdownFileRef = {
	owner: string
	repo: string
	path: string
	ref: string
	/** Optional ISR revalidate (seconds) applied to a raw-host fetch. */
	revalidate?: number
	/** Cache tags applied to a raw-host fetch. */
	tags?: string[]
	/** Abort signal applied to a raw-host fetch. */
	signal?: AbortSignal
	/** Skip the contents API for a public source that raw GitHub can serve. */
	transport?: 'api-first' | 'raw-only'
}

/**
 * Repos a post may source its body from: the ones that push to our GitHub
 * webhooks. Editors type the source, so without this list a server-side token
 * would let them publish any file that token can read. Add a repo here before
 * pointing a post at it.
 */
export const GITHUB_SOURCE_REPOS = [
	'mattpocock/skills',
	'mattpocock/sandcastle',
	'mattpocock/dictionary-of-ai-coding',
	'mattpocock/ai-coding-dictionary',
] as const

const allowedRepos: ReadonlySet<string> = new Set(GITHUB_SOURCE_REPOS)

/**
 * Refuses other repos, and refs or paths that climb out of an allowed one:
 * `fetch` resolves `..`, so `skills/main/../../../other/repo` would leave it.
 */
function allowedFileRef(
	owner: string,
	repo: string,
	ref: string,
	path: string,
): GithubMarkdownFileRef | null {
	if (!allowedRepos.has(`${owner}/${repo}`.toLowerCase())) return null
	if (/[/\\]/.test(ref)) return null
	const segments = [ref, ...path.split(/[/\\]/)]
	if (segments.some((segment) => ['', '.', '..'].includes(segment))) return null
	return { owner, repo, ref, path }
}

function safeDecode(segment: string): string {
	try {
		return decodeURIComponent(segment)
	} catch {
		return segment
	}
}

/**
 * Parse a source string into a concrete repo file reference. Accepts a GitHub
 * blob URL, a raw.githubusercontent URL, or an `owner/repo/path/to/file.md`
 * shorthand (defaulting to the `main` ref). Null for anything else, including
 * a repo that isn't in `GITHUB_SOURCE_REPOS`.
 *
 * Note: the ref is taken as a single path segment, so branch/tag names that
 * contain `/` (e.g. `feature/x`) can't be disambiguated from a URL alone and
 * are unsupported — use a single-segment branch like `main`.
 */
export function parseGithubSource(
	source: string,
): GithubMarkdownFileRef | null {
	const trimmed = source.trim()
	if (!trimmed) return null

	try {
		const url = new URL(trimmed)
		// pathname segments are percent-encoded; decode so the resulting path
		// matches the plain paths GitHub sends in push webhooks (and that the API
		// expects).
		const segments = url.pathname.split('/').filter(Boolean).map(safeDecode)

		if (url.hostname === 'github.com') {
			// /{owner}/{repo}/blob/{ref}/{...path}
			const [owner, repo, kind, ref, ...rest] = segments
			if (owner && repo && kind === 'blob' && ref && rest.length) {
				return allowedFileRef(owner, repo, ref, rest.join('/'))
			}
			return null
		}

		if (url.hostname === 'raw.githubusercontent.com') {
			// /{owner}/{repo}/{ref}/{...path}
			const [owner, repo, ref, ...rest] = segments
			if (owner && repo && ref && rest.length) {
				return allowedFileRef(owner, repo, ref, rest.join('/'))
			}
			return null
		}

		return null
	} catch {
		// Not a URL — fall back to `owner/repo/path` shorthand.
		const segments = trimmed.split('/').filter(Boolean)
		const [owner, repo, ...rest] = segments
		if (owner && repo && rest.length) {
			return allowedFileRef(owner, repo, 'main', rest.join('/'))
		}
		return null
	}
}

function rawRetryDelay(attempt: number, retryAfter?: string | null) {
	if (retryAfter) {
		const delay = /^\d+$/.test(retryAfter)
			? Number(retryAfter) * 1000
			: Date.parse(retryAfter) - Date.now()
		if (delay >= 0) return Math.min(delay, 5000)
	}
	return (attempt === 1 ? 500 : 2000) + Math.floor(Math.random() * 100)
}

function waitForRawRetry(ms: number, signal?: AbortSignal) {
	signal?.throwIfAborted()
	return new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', abort)
			resolve()
		}, ms)
		function abort() {
			clearTimeout(timer)
			reject(signal?.reason)
		}
		signal?.addEventListener('abort', abort, { once: true })
	})
}

async function fetchFromRawHost(ref: GithubMarkdownFileRef): Promise<string> {
	const { owner, repo, path, ref: gitRef, revalidate, tags, signal } = ref
	const next =
		revalidate !== undefined || tags?.length
			? {
					...(revalidate !== undefined ? { revalidate } : {}),
					...(tags?.length ? { tags } : {}),
				}
			: undefined
	const url = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(gitRef)}/${path
		.split('/')
		.map(encodeURIComponent)
		.join('/')}`

	for (let attempt = 1; ; attempt++) {
		signal?.throwIfAborted()
		let response: Response
		try {
			response = await fetch(url, {
				...(next ? { next } : {}),
				...(signal ? { signal } : {}),
				// Next dedupes GETs within a render, including failures. Keepalive
				// opts retries out even when revalidation strips the signal.
				...(attempt > 1 ? { keepalive: true } : {}),
			})
			if (response.ok) return await response.text()
		} catch (error) {
			signal?.throwIfAborted()
			if (attempt === 3) throw error
			await waitForRawRetry(rawRetryDelay(attempt), signal)
			continue
		}

		const { status } = response
		void response.body?.cancel().catch(() => {})
		if (attempt === 3 || (status !== 429 && (status < 500 || status >= 600))) {
			throw Object.assign(
				new Error(
					`Failed to fetch ${owner}/${repo}/${path} fallback: ${status}`,
				),
				{ status },
			)
		}
		await waitForRawRetry(
			rawRetryDelay(attempt, response.headers.get('retry-after')),
			signal,
		)
	}
}

export async function fetchGithubMarkdownFile(
	ref: GithubMarkdownFileRef,
): Promise<string> {
	const { owner, repo, path } = ref
	const operation = path.toLowerCase() === 'readme.md' ? 'readme' : 'markdown'
	const cacheTtlMs = ref.revalidate
		? ref.revalidate * 1_000
		: operation === 'readme'
			? 3_600_000
			: -1

	if (ref.transport === 'raw-only') {
		return fetchFromRawHost(ref)
	}

	// An API response without inline content and the API fallback can both
	// reach the same raw file. Share one retry budget across those paths.
	let raw: Promise<string> | undefined
	const readRaw = () => (raw ??= fetchFromRawHost(ref))
	return readGithubSource({
		cacheKey: `contents:${owner}/${repo}/${ref.ref}/${path}`,
		operation,
		authMode: githubSourceAuthMode,
		cacheTtlMs,
		anonymousFallback: readRaw,
		request: async () => {
			const response = await githubSourceOctokit.rest.repos.getContent({
				owner,
				repo,
				path,
				ref: ref.ref,
			})

			const data = response.data
			if (
				!Array.isArray(data) &&
				data.type === 'file' &&
				data.content &&
				data.encoding === 'base64'
			) {
				return Buffer.from(data.content, 'base64').toString('utf8')
			}

			// Large files come back as `encoding: 'none'` with empty content; the
			// raw host serves them fine.
			return readRaw()
		},
		fallback: async (error) => {
			if (!isGithubSourceDegradableError(error)) throw error
			return readRaw()
		},
		cacheFallback: true,
	})
}
