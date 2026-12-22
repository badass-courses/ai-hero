import { NextRequest, NextResponse } from 'next/server'
import { canMutateOwnContent } from '@/ability'
import { bodyVideoPolicyForRequest } from '@/server/body-video-policy-for-request'
import {
	createPost,
	deletePost,
	getPostById,
	getPosts,
	PostError,
	updatePost,
} from '@/lib/posts/posts.service'
import { sanitizeResourcePayload } from '@/lib/resource-api-sanitizer'
import { getUserAbilityForRequest } from '@/server/ability-for-request'
import { log } from '@/server/logger'
import {
	canCreateContentDraft,
	canCreateContentRelation,
	canPublishContent,
	canUpdateContentDraft,
	canUpdateContentRelation,
} from '@/server/pat-scopes'
import { withSkill } from '@/server/with-skill'

const corsHeaders = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

export async function OPTIONS() {
	return NextResponse.json({}, { headers: corsHeaders })
}

const getPostsHandler = async (request: NextRequest) => {
	const { searchParams } = new URL(request.url)
	const slugOrId = searchParams.get('slugOrId')

	try {
		const { ability, user } = await getUserAbilityForRequest(request)
		await log.info('api.posts.get.started', {
			userId: user?.id,
			slugOrId,
			hasAbility: !!ability,
		})
		if (!user) {
			return NextResponse.json(
				{ error: 'Unauthorized', docs: '/api' },
				{ status: 401, headers: corsHeaders },
			)
		}

		const result = await getPosts({
			userId: user?.id,
			ability,
			slug: slugOrId,
		})

		await log.info('api.posts.get.success', {
			userId: user?.id,
			slugOrId,
			resultCount: Array.isArray(result) ? result.length : 1,
		})

		return NextResponse.json(sanitizeResourcePayload(result), { headers: corsHeaders })
	} catch (error) {
		if (error instanceof PostError) {
			await log.error('api.posts.get.error', {
				error: error.message,
				details: error.details,
				statusCode: error.statusCode,
				slugOrId,
			})
			return NextResponse.json(
				{
					error: error.message,
					details: error.details,
					...(error.statusCode === 401 || error.statusCode === 403
						? { docs: '/api' }
						: {}),
				},
				{ status: error.statusCode, headers: corsHeaders },
			)
		}
		await log.error('api.posts.get.failed', {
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
export const GET = withSkill(getPostsHandler)

const createPostHandler = async (request: NextRequest) => {
	try {
		const { ability, authMethod, user } =
			await getUserAbilityForRequest(request)
		if (!user) {
			await log.warn('api.posts.post.unauthorized')
			return NextResponse.json(
				{ error: 'Unauthorized', docs: '/api' },
				{ status: 401, headers: corsHeaders },
			)
		}
		if (!canCreateContentDraft(ability)) {
			return NextResponse.json(
				{ error: 'Forbidden', docs: '/api' },
				{ status: 403, headers: corsHeaders },
			)
		}

		const body = await request.json()
		if (
			authMethod === 'personal-access-token' &&
			(body.videoResourceId || body.parentLessonId) &&
			!canCreateContentRelation(ability)
		) {
			return NextResponse.json(
				{ error: 'Forbidden: content:relations scope required', docs: '/api' },
				{ status: 403, headers: corsHeaders },
			)
		}
		await log.info('api.posts.post.started', {
			userId: user.id,
			title: body.title,
		})

		const result = await createPost({ data: body, userId: user.id, ability })

		await log.info('api.posts.post.success', {
			userId: user.id,
			postId: result.id,
			title: result.fields?.title,
		})

		return NextResponse.json(sanitizeResourcePayload(result), { status: 201, headers: corsHeaders })
	} catch (error) {
		if (error instanceof PostError) {
			await log.error('api.posts.post.error', {
				error: error.message,
				details: error.details,
				statusCode: error.statusCode,
			})
			return NextResponse.json(
				{
					error: error.message,
					details: error.details,
					...(error.statusCode === 401 || error.statusCode === 403
						? { docs: '/api' }
						: {}),
				},
				{ status: error.statusCode, headers: corsHeaders },
			)
		}
		await log.error('api.posts.post.failed', {
			error: error instanceof Error ? error.message : 'Unknown error',
			stack: error instanceof Error ? error.stack : undefined,
		})
		return NextResponse.json(
			{ error: 'Internal server error' },
			{ status: 500, headers: corsHeaders },
		)
	}
}
export const POST = withSkill(createPostHandler)

const updatePostHandler = async (request: NextRequest) => {
	const { searchParams } = new URL(request.url)
	const action = searchParams.get('action')
	const id = searchParams.get('id')

	try {
		const { ability, authMethod, user } =
			await getUserAbilityForRequest(request)
		if (!user) {
			await log.warn('api.posts.put.unauthorized', {
				postId: id,
			})
			return NextResponse.json(
				{ error: 'Unauthorized', docs: '/api' },
				{ status: 401, headers: corsHeaders },
			)
		}
		const canApplyAction =
			authMethod === 'personal-access-token'
				? action === 'publish'
					? canPublishContent(ability)
					: action === null || action === 'save'
						? canUpdateContentDraft(ability)
						: false
				: canMutateOwnContent(ability, user.id)
		if (!canApplyAction) {
			return NextResponse.json(
				{ error: 'Forbidden', docs: '/api' },
				{ status: 403, headers: corsHeaders },
			)
		}

		if (!id) {
			await log.warn('api.posts.put.invalid', {
				userId: user.id,
				error: 'Missing post ID',
			})
			return NextResponse.json(
				{ error: 'Missing post ID' },
				{ status: 400, headers: corsHeaders },
			)
		}

		const body = await request.json()
		if (
			authMethod === 'personal-access-token' &&
			(action === null || action === 'save') &&
			body?.fields?.state !== undefined
		) {
			return NextResponse.json(
				{
					error: 'Forbidden: use content:publish for state changes',
					docs: '/api',
				},
				{ status: 403, headers: corsHeaders },
			)
		}
		if (
			authMethod === 'personal-access-token' &&
			(Array.isArray(body?.tags) || body?.videoResourceId) &&
			!canUpdateContentRelation(ability)
		) {
			return NextResponse.json(
				{ error: 'Forbidden: content:relations scope required', docs: '/api' },
				{ status: 403, headers: corsHeaders },
			)
		}
		await log.info('api.posts.put.started', {
			userId: user.id,
			postId: id,
			action,
			changes: Object.keys(body),
		})

		const result = await updatePost({
			id,
			data: body,
			action,
			userId: user.id,
			ability,
			bodyVideoPolicy: bodyVideoPolicyForRequest({ ability, authMethod, user }),
		})

		await log.info('api.posts.put.success', {
			userId: user.id,
			postId: id,
			action,
		})

		return NextResponse.json(sanitizeResourcePayload(result), { headers: corsHeaders })
	} catch (error) {
		if (error instanceof PostError) {
			await log.error('api.posts.put.error', {
				error: error.message,
				details: error.details,
				statusCode: error.statusCode,
				postId: id,
				action,
			})
			return NextResponse.json(
				{
					error: error.message,
					details: error.details,
					...(error.statusCode === 401 || error.statusCode === 403
						? { docs: '/api' }
						: {}),
				},
				{ status: error.statusCode, headers: corsHeaders },
			)
		}
		await log.error('api.posts.put.failed', {
			error: error instanceof Error ? error.message : 'Unknown error',
			stack: error instanceof Error ? error.stack : undefined,
			postId: id,
			action,
		})
		return NextResponse.json(
			{ error: 'Internal server error' },
			{ status: 500, headers: corsHeaders },
		)
	}
}
export const PUT = withSkill(updatePostHandler)

const deletePostHandler = async (request: NextRequest) => {
	const { searchParams } = new URL(request.url)
	const id = searchParams.get('id')

	try {
		const { ability, user } = await getUserAbilityForRequest(request)
		if (!user) {
			return NextResponse.json(
				{ error: 'Unauthorized', docs: '/api' },
				{ status: 401, headers: corsHeaders },
			)
		}
		if (!canMutateOwnContent(ability, user.id, 'delete')) {
			return NextResponse.json(
				{ error: 'Forbidden', docs: '/api' },
				{ status: 403, headers: corsHeaders },
			)
		}

		await log.info('api.posts.delete.started', {
			userId: user?.id,
			postId: id,
		})

		const result = await deletePost({ id: id || '', ability })

		await log.info('api.posts.delete.success', {
			userId: user?.id,
			postId: id,
		})

		return NextResponse.json(sanitizeResourcePayload(result), { headers: corsHeaders })
	} catch (error) {
		if (error instanceof PostError) {
			await log.error('api.posts.delete.error', {
				error: error.message,
				details: error.details,
				statusCode: error.statusCode,
				postId: id,
			})
			return NextResponse.json(
				{
					error: error.message,
					details: error.details,
					...(error.statusCode === 401 || error.statusCode === 403
						? { docs: '/api' }
						: {}),
				},
				{ status: error.statusCode, headers: corsHeaders },
			)
		}
		await log.error('api.posts.delete.failed', {
			error: error instanceof Error ? error.message : 'Unknown error',
			stack: error instanceof Error ? error.stack : undefined,
			postId: id,
		})
		return NextResponse.json(
			{ error: 'Internal server error' },
			{ status: 500, headers: corsHeaders },
		)
	}
}
export const DELETE = withSkill(deletePostHandler)
