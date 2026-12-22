import { NextRequest, NextResponse } from 'next/server'
import { canMutateOwnContent } from '@/ability'
import {
	getLessons,
	LessonError,
	updateLesson,
} from '@/lib/lessons/lessons.service'
import { sanitizeResourcePayload } from '@/lib/resource-api-sanitizer'
import { getUserAbilityForRequest } from '@/server/ability-for-request'
import { bodyVideoPolicyForRequest } from '@/server/body-video-policy-for-request'
import { log } from '@/server/logger'
import {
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

const getLessonsHandler = async (request: NextRequest) => {
	const { searchParams } = new URL(request.url)
	const slugOrId = searchParams.get('slugOrId')

	try {
		const { ability, user } = await getUserAbilityForRequest(request)
		await log.info('api.lessons.get.started', {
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

		const result = await getLessons({
			userId: user?.id,
			ability,
			slug: slugOrId,
		})

		await log.info('api.lessons.get.success', {
			userId: user?.id,
			slugOrId,
			resultCount: Array.isArray(result) ? result.length : 1,
		})

		return NextResponse.json(sanitizeResourcePayload(result), { headers: corsHeaders })
	} catch (error) {
		if (error instanceof LessonError) {
			await log.error('api.lessons.get.error', {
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
		await log.error('api.lessons.get.failed', {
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
export const GET = withSkill(getLessonsHandler)

const updateLessonHandler = async (request: NextRequest) => {
	const { searchParams } = new URL(request.url)
	const id = searchParams.get('id')

	try {
		const { ability, authMethod, user } =
			await getUserAbilityForRequest(request)
		await log.debug('api.lessons.auth-check', {
			userId: user?.id,
			lessonId: id,
			hasAbility: Boolean(ability),
		})
		if (!user) {
			await log.warn('api.lessons.put.unauthorized', {
				lessonId: id,
			})
			return NextResponse.json(
				{ error: 'Unauthorized', docs: '/api' },
				{ status: 401, headers: corsHeaders },
			)
		}
		if (
			authMethod !== 'personal-access-token' &&
			!canMutateOwnContent(ability, user.id)
		) {
			return NextResponse.json(
				{ error: 'Forbidden', docs: '/api' },
				{ status: 403, headers: corsHeaders },
			)
		}
		if (
			authMethod === 'personal-access-token' &&
			!canUpdateContentDraft(ability) &&
			!canPublishContent(ability)
		) {
			return NextResponse.json(
				{ error: 'Forbidden', docs: '/api' },
				{ status: 403, headers: corsHeaders },
			)
		}

		if (!id) {
			await log.warn('api.lessons.put.invalid', {
				userId: user.id,
				error: 'Missing lesson ID',
			})
			return NextResponse.json(
				{ error: 'Missing lesson ID' },
				{ status: 400, headers: corsHeaders },
			)
		}

		const body = await request.json()
		const action = typeof body?.action === 'string' ? body.action : 'save'
		if (
			authMethod === 'personal-access-token' &&
			!(
				(action === 'publish' && canPublishContent(ability)) ||
				(action === 'save' && canUpdateContentDraft(ability))
			)
		) {
			return NextResponse.json(
				{ error: 'Forbidden', docs: '/api' },
				{ status: 403, headers: corsHeaders },
			)
		}
		if (
			authMethod === 'personal-access-token' &&
			action === 'save' &&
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
			Array.isArray(body?.tags) &&
			!canUpdateContentRelation(ability)
		) {
			return NextResponse.json(
				{ error: 'Forbidden: content:relations scope required', docs: '/api' },
				{ status: 403, headers: corsHeaders },
			)
		}
		await log.info('api.lessons.put.started', {
			userId: user.id,
			lessonId: id,
			changes: Object.keys(body),
		})

		const result = await updateLesson({
			bodyVideoPolicy: bodyVideoPolicyForRequest({ ability, authMethod, user }),
			id,
			data: body,
			action: body.action,
			userId: user.id,
			ability,
		})

		await log.info('api.lessons.put.success', {
			userId: user.id,
			lessonId: id,
		})

		return NextResponse.json(sanitizeResourcePayload(result), { headers: corsHeaders })
	} catch (error) {
		if (error instanceof LessonError) {
			await log.error('api.lessons.put.error', {
				error: error.message,
				details: error.details,
				statusCode: error.statusCode,
				lessonId: id,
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
		if (error instanceof Error) {
			await log.error('api.lessons.put.error', {
				error: error.message,
				stack: error.stack,
				lessonId: id,
			})
			return NextResponse.json(
				{ error: error.message },
				{ status: 500, headers: corsHeaders },
			)
		}
		await log.error('api.lessons.put.failed', {
			error: 'Unknown error',
			lessonId: id,
		})
		return NextResponse.json(
			{ error: 'Internal server error' },
			{ status: 500, headers: corsHeaders },
		)
	}
}
export const PUT = withSkill(updateLessonHandler)
