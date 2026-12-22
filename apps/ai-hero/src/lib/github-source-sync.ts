import crypto from 'node:crypto'
import { revalidateTag } from 'next/cache'
import { getAbility } from '@/ability'
import { requireAttachableBodyVideos, type BodyVideoPolicy } from '@/lib/body-video-authorization'
import { VideoAttachmentForbidden } from '@/lib/video-attachment-guard'
import { courseBuilderAdapter, db } from '@/db'
import { contentResource } from '@/db/schema'
import { getGithubSourceErrorStatus } from '@/lib/github-source-resilience'
import {
	fetchGithubMarkdownFile,
	GITHUB_SOURCE_REPOS,
	parseGithubSource,
} from '@/lib/github-markdown'
import { upsertPostToTypeSense } from '@/lib/typesense-query'
import { log } from '@/server/logger'
import { sql } from 'drizzle-orm'

/**
 * Sync engine for "GitHub-sourced" posts. A post opts in by setting
 * `fields.githubSource` to a markdown file in a GitHub repo (e.g. a skill's
 * SKILL.md). When the source file changes, this updates the post's `body` (and
 * `description` from frontmatter) to match. Everything else about the post —
 * its slug, cover image, attached video, list membership, title — stays
 * CMS-owned and is never touched here.
 *
 * Change detection is a content hash stored in `fields.githubSourceSha`, so a
 * sync that fetches identical content is a no-op.
 */

type ParsedMarkdown = {
	body: string
	description: string | null
}

/**
 * Strip a leading YAML frontmatter block so the page renders the content (not
 * the `---` header), and pull a top-level `description` out of it when present.
 *
 * Only treats the leading block as frontmatter when it opens at the very start
 * and closes with a `---` on its own line, so a body thematic break or a
 * `----` rule isn't mistaken for the closing fence. Only top-level (unindented)
 * keys are read, so a nested `description:` can't become the post description.
 */
export function splitFrontmatter(markdown: string): ParsedMarkdown {
	const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)
	if (!match) {
		return { body: markdown, description: null }
	}

	const yaml = match[1] ?? ''
	const body = markdown.slice(match[0].length)

	let description: string | null = null
	for (const line of yaml.split('\n')) {
		const fieldMatch = line.match(/^description:[ \t]*(.+?)[ \t\r]*$/)
		if (fieldMatch?.[1]) {
			description = fieldMatch[1].replace(/^['"]|['"]$/g, '')
			break
		}
	}

	return { body, description }
}

function contentHash(content: string): string {
	return crypto.createHash('sha256').update(content).digest('hex')
}

export type SyncStatus = 'updated' | 'unchanged' | 'skipped' | 'error'

export type SyncResult = {
	id: string
	slug?: string
	status: SyncStatus
	reason?: string
}

type SyncableResource = {
	id: string
	fields: Record<string, unknown> | null
}

function getStringField(
	fields: Record<string, unknown>,
	key: string,
): string | undefined {
	const value = fields[key]
	return typeof value === 'string' ? value : undefined
}

/**
 * Sync a single post from its `githubSource`. No-op when the source is unset,
 * unparseable, or unchanged since the last sync.
 */
export async function syncPostFromGithubSource(
	resource: SyncableResource,
	// Automation has no author to authorize a new embed from mutable remote Markdown.
	videoPolicy: BodyVideoPolicy = { ability: getAbility(), allowEmbeds: false },
): Promise<SyncResult> {
	const fields = resource.fields ?? {}
	const source = getStringField(fields, 'githubSource')?.trim() ?? ''
	const slug = getStringField(fields, 'slug')

	if (!source) {
		return {
			id: resource.id,
			slug,
			status: 'skipped',
			reason: 'no githubSource',
		}
	}

	const refInfo = parseGithubSource(source)
	if (!refInfo) {
		await log.warn('github-source.sync.invalid-source', {
			id: resource.id,
			slug,
			sourceConfigured: true,
		})
		return {
			id: resource.id,
			slug,
			status: 'error',
			reason: `githubSource must be a file in one of: ${GITHUB_SOURCE_REPOS.join(', ')}`,
		}
	}

	try {
		const markdown = await fetchGithubMarkdownFile(refInfo)
		const hash = contentHash(markdown)

		if (getStringField(fields, 'githubSourceSha') === hash) {
			return { id: resource.id, slug, status: 'unchanged' }
		}

		const { body, description } = splitFrontmatter(markdown)
		await requireAttachableBodyVideos({
			previous: fields,
			changes: { body },
			...videoPolicy,
		})

		// Only write the fields this sync owns. The adapter merges these onto a
		// fresh read of the row, so a concurrent CMS edit to title/slug/cover is
		// preserved rather than clobbered by a stale snapshot.
		const nextFields: Record<string, unknown> = {
			body,
			githubSourceSha: hash,
		}
		// Use the frontmatter description when the source provides one, but never
		// wipe a CMS-authored description when the source has none — respect what
		// the editor set. Title stays CMS-owned either way.
		if (description) {
			nextFields.description = description
		}

		const updated = await courseBuilderAdapter.updateContentResourceFields({
			id: resource.id,
			fields: nextFields,
		})

		// Keep search in sync with the new body, matching every other body-write
		// path. A typesense failure must not fail the sync.
		try {
			if (updated) {
				await upsertPostToTypeSense(updated, 'save')
			}
		} catch (error) {
			await log.error('github-source.sync.typesense-failed', {
				id: resource.id,
				slug,
				error: error instanceof Error ? error.message : String(error),
			})
		}

		revalidateTag('posts', 'max')

		await log.info('github-source.sync.updated', {
			id: resource.id,
			slug,
			sourceKind: 'github-markdown',
		})

		return { id: resource.id, slug, status: 'updated' }
	} catch (error) {
		if (error instanceof VideoAttachmentForbidden) {
			return {
				id: resource.id,
				slug,
				status: 'error',
				reason: 'Video embed not authorized',
			}
		}
		const status = getGithubSourceErrorStatus(error)
		await log.error('github-source.sync.failed', {
			id: resource.id,
			slug,
			sourceKind: 'github-markdown',
			status,
			errorCategory: status ? 'github-http-error' : 'github-source-error',
		})
		return {
			id: resource.id,
			slug,
			status: 'error',
			reason: status
				? `github source request failed (${status})`
				: 'github source request failed',
		}
	}
}

async function getGithubSourcedResources(): Promise<SyncableResource[]> {
	const resources = await db.query.contentResource.findMany({
		// Scoped to posts (the feature owns post bodies only). `<> ''` also
		// excludes a missing key (JSON_UNQUOTE(NULL) is NULL, and NULL <> '' is
		// not true), so posts saved with an empty githubSource — which the form
		// persists by default — don't get scanned every run.
		where: sql`${contentResource.type} = 'post' AND JSON_UNQUOTE(JSON_EXTRACT(${contentResource.fields}, "$.githubSource")) <> ''`,
	})

	return resources.map((resource) => ({
		id: resource.id,
		fields: (resource.fields as Record<string, unknown> | null) ?? null,
	}))
}

export type SyncAllOptions = {
	/**
	 * Repo-relative file paths that changed (from a push webhook). When provided
	 * and non-empty, only posts whose source path is in the list are synced. An
	 * empty or omitted list syncs every github-sourced post.
	 */
	changedPaths?: string[]
	/**
	 * `owner/repo` the push came from. Several repos share the webhook (skills,
	 * Sandcastle), and a path like `README.md` exists in each, so a push only
	 * syncs posts sourced from its own repo.
	 */
	repositoryFullName?: string
}

type SyncCandidate = { fields: Record<string, unknown> | null }

/** The posts a sync request should touch. */
export function selectSyncTargets<T extends SyncCandidate>(
	resources: T[],
	{ changedPaths, repositoryFullName }: SyncAllOptions,
): T[] {
	const repository = repositoryFullName?.toLowerCase()
	if (!changedPaths?.length && !repository) return resources

	return resources.filter((resource) => {
		const source = getStringField(resource.fields ?? {}, 'githubSource')
		const refInfo = source ? parseGithubSource(source) : null
		if (!refInfo) return false
		if (
			repository &&
			`${refInfo.owner}/${refInfo.repo}`.toLowerCase() !== repository
		) {
			return false
		}
		return changedPaths?.length ? changedPaths.includes(refInfo.path) : true
	})
}

export async function syncAllGithubSourcedPosts(
	options: SyncAllOptions = {},
): Promise<SyncResult[]> {
	const resources = await getGithubSourcedResources()
	const targets = selectSyncTargets(resources, options)

	const results: SyncResult[] = []
	for (const resource of targets) {
		results.push(await syncPostFromGithubSource(resource))
	}

	return results
}
