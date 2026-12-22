import { NextRequest, NextResponse } from 'next/server'
import { courseBuilderAdapter, db } from '@/db'
import { contentResource } from '@/db/schema'
import { getPage } from '@/lib/pages-query'
import { PageSchema, UpdatePageSchema } from '@/lib/pages'
import { sanitizeResourcePayload } from '@/lib/resource-api-sanitizer'
import { getUserAbilityForRequest } from '@/server/ability-for-request'
import { requireAttachableBodyVideos } from '@/lib/body-video-authorization'
import { VideoAttachmentForbidden } from '@/lib/video-attachment-guard'
import { bodyVideoPolicyForRequest } from '@/server/body-video-policy-for-request'
import { log } from '@/server/logger'
import { canMutateOwnContent } from '@/ability'
import { canPublishContent, canUpdateContentDraft } from '@/server/pat-scopes'
import { withSkill } from '@/server/with-skill'
import { subject } from '@casl/ability'
import { and, desc, eq } from 'drizzle-orm'
import { revalidateTag } from 'next/cache'
import { z } from 'zod'

const corsHeaders = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

export async function OPTIONS() {
	return NextResponse.json({}, { headers: corsHeaders })
}

const getPagesHandler = async (request: NextRequest) => {
	const { searchParams } = new URL(request.url)
	const slugOrId = searchParams.get('slugOrId')

	try {
		const { ability, user } = await getUserAbilityForRequest(request)

		if (!user) {
			await log.warn('api.pages.get.unauthorized', {})
			return NextResponse.json(
				{ error: 'Unauthorized' },
				{ status: 401, headers: corsHeaders },
			)
		}

		if (ability.cannot('manage', 'all')) {
			await log.warn('api.pages.get.forbidden', { userId: user.id })
			return NextResponse.json(
				{ error: 'Forbidden: Admin access required' },
				{ status: 403, headers: corsHeaders },
			)
		}

		if (slugOrId) {
			const page = await getPage(slugOrId)
			if (!page) {
				return NextResponse.json(
					{ error: 'Page not found' },
					{ status: 404, headers: corsHeaders },
				)
			}
			await log.info('api.pages.get.success', {
				userId: user.id,
				pageId: page.id,
			})
			return NextResponse.json(sanitizeResourcePayload(page), { headers: corsHeaders })
		}

		const rows = await db.query.contentResource.findMany({
			where: eq(contentResource.type, 'page'),
			orderBy: desc(contentResource.createdAt),
		})

		const parsed = z.array(PageSchema).safeParse(rows)
		const pages = parsed.success ? parsed.data : []

		await log.info('api.pages.get.success', {
			userId: user.id,
			resultCount: pages.length,
		})
		return NextResponse.json(sanitizeResourcePayload(pages), { headers: corsHeaders })
	} catch (error) {
		await log.error('api.pages.get.failed', {
			error: error instanceof Error ? error.message : 'Unknown error',
			stack: error instanceof Error ? error.stack : undefined,
			slugOrId,
		})
		return NextResponse.json(
			{ error: 'Internal server error' },
			{ status: 500, headers: corsHeaders },
		)
	}
}
export const GET = withSkill(getPagesHandler)

const updatePageHandler = async (request: NextRequest) => {
	const { searchParams } = new URL(request.url)
	const id = searchParams.get('id')

	try {
		const { ability, authMethod, user } =
			await getUserAbilityForRequest(request)

		if (!user) {
			await log.warn('api.pages.put.unauthorized', { pageId: id })
			return NextResponse.json(
				{ error: 'Unauthorized' },
				{ status: 401, headers: corsHeaders },
			)
		}

		if (
			authMethod !== 'personal-access-token' &&
			!canMutateOwnContent(ability, user.id)
		) {
			await log.warn('api.pages.put.forbidden', {
				userId: user.id,
				pageId: id,
			})
			return NextResponse.json(
				{ error: 'Forbidden: Insufficient permissions' },
				{ status: 403, headers: corsHeaders },
			)
		}

		if (!id) {
			return NextResponse.json(
				{ error: 'Missing page id' },
				{ status: 400, headers: corsHeaders },
			)
		}

		const body = await request.json()
		const parsed = UpdatePageSchema.safeParse(body)
		if (!parsed.success) {
			return NextResponse.json(
				{ error: 'Invalid input', details: parsed.error.format() },
				{ status: 400, headers: corsHeaders },
			)
		}

		const currentPage = await getPage(id)
		if (!currentPage) {
			return NextResponse.json(
				{ error: 'Page not found' },
				{ status: 404, headers: corsHeaders },
			)
		}

		if (authMethod !== 'personal-access-token') {
			// The entry check does not authorize this page. Ownership and state
			// transitions are checked against the stored record.
			const nextState = parsed.data.fields.state
			const stateChanges =
				nextState !== undefined && nextState !== currentPage.fields.state
			const allowed =
				ability.can('update', subject('Content', currentPage)) &&
				(!stateChanges ||
					(nextState === 'published'
						? canPublishContent(ability, currentPage)
						: nextState === 'archived' || nextState === 'deleted'
							? ability.can('delete', subject('Content', currentPage))
							: true))
			if (!allowed) {
				await log.warn('api.pages.put.forbidden', {
					userId: user.id,
					pageId: id,
				})
				return NextResponse.json(
					{ error: 'Forbidden: Insufficient permissions' },
					{ status: 403, headers: corsHeaders },
				)
			}
		}

		if (authMethod === 'personal-access-token') {
			const { state, ...draftFields } = parsed.data.fields
			const hasDraftMutation =
				Object.keys(draftFields).length > 0 || state !== 'published'
			const allowed =
				state !== 'archived' &&
				state !== 'deleted' &&
				(!hasDraftMutation ||
					(currentPage.fields.state === 'draft' &&
						canUpdateContentDraft(ability))) &&
				(state !== 'published' || canPublishContent(ability))
			if (!allowed) {
				await log.warn('api.pages.put.forbidden', {
					userId: user.id,
					pageId: id,
				})
				return NextResponse.json(
					{ error: 'Forbidden: Insufficient PAT scopes', docs: '/api' },
					{ status: 403, headers: corsHeaders },
				)
			}
		}

		const incoming = parsed.data.fields
		await requireAttachableBodyVideos({
			previous: currentPage.fields,
			changes: incoming,
			...bodyVideoPolicyForRequest({ ability, authMethod, user }),
		})
		// Slugs are intentionally NOT regenerated when the title changes — only
		// an explicit edit to the slug field changes the slug.
		const nextSlug = incoming.slug ?? currentPage.fields.slug

		await log.info('api.pages.put.started', {
			userId: user.id,
			pageId: id,
			changes: Object.keys(incoming),
		})

		const updated = await courseBuilderAdapter.updateContentResourceFields({
			id: currentPage.id,
			fields: {
				...currentPage.fields,
				...incoming,
				slug: nextSlug,
			},
		})

		revalidateTag('pages', 'max')

		await log.info('api.pages.put.success', {
			userId: user.id,
			pageId: id,
		})

		return NextResponse.json(sanitizeResourcePayload(updated), { headers: corsHeaders })
	} catch (error) {
		if (error instanceof VideoAttachmentForbidden) {
			return NextResponse.json(
				{ error: 'Forbidden' },
				{ status: 403, headers: corsHeaders },
			)
		}
		await log.error('api.pages.put.failed', {
			error: error instanceof Error ? error.message : 'Unknown error',
			stack: error instanceof Error ? error.stack : undefined,
			pageId: id,
		})
		return NextResponse.json(
			{ error: 'Internal server error' },
			{ status: 500, headers: corsHeaders },
		)
	}
}
export const PUT = withSkill(updatePageHandler)
