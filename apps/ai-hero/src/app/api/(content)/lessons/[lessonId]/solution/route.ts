import { NextRequest, NextResponse } from 'next/server'
import { sanitizeResourcePayload } from '@/lib/resource-api-sanitizer'
import {
	createSolutionForLesson,
	deleteSolutionForLesson,
	getSolutionForLesson,
	SolutionError,
	updateSolutionForLesson,
} from '@/lib/solutions/solutions.service'
import { getUserAbilityForRequest } from '@/server/ability-for-request'
import { log } from '@/server/logger'
import { withSkill } from '@/server/with-skill'

const corsHeaders = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

export async function OPTIONS() {
	return NextResponse.json({}, { headers: corsHeaders })
}

const getLessonSolutionHandler = async (
	request: NextRequest,
	{ params }: { params: Promise<{ lessonId: string }> },
) => {
	const { lessonId } = await params

	try {
		const { ability, user } = await getUserAbilityForRequest(request)
		await log.info('api.lessons.solution.get.started', {
			userId: user?.id,
			lessonId,
			hasAbility: !!ability,
		})
		if (!user) {
			return NextResponse.json(
				{ error: 'Unauthorized', docs: '/api' },
				{ status: 401, headers: corsHeaders },
			)
		}

		const result = await getSolutionForLesson(lessonId, ability)

		await log.info('api.lessons.get.success', {
			userId: user?.id,
			lessonId,
			solutionId: result.id,
		})

		return NextResponse.json(sanitizeResourcePayload(result), { headers: corsHeaders })
	} catch (error) {
		if (error instanceof SolutionError) {
			await log.error('api.lessons.get.error', {
				error: error.message,
				details: error.details,
				statusCode: error.statusCode,
				lessonId,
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
			lessonId,
		})
		return NextResponse.json(
			{ error: 'Internal server error' },
			{ status: 500, headers: corsHeaders },
		)
	}
}
export const GET = withSkill(getLessonSolutionHandler)

const updateLessonSolutionHandler = async (
	request: NextRequest,
	{ params }: { params: Promise<{ lessonId: string }> },
) => {
	const { lessonId } = await params
	try {
		const { ability, authMethod, user } =
			await getUserAbilityForRequest(request)
		await log.info('api.lessons.solution.put.started', {
			userId: user?.id,
			lessonId,
			hasAbility: !!ability,
		})

		if (!user?.id) {
			await log.warn('api.lessons.solution.put.unauthorized', {
				userId: user?.id,
				lessonId,
			})
			return NextResponse.json(
				{ error: 'Unauthorized', docs: '/api' },
				{ status: 401 },
			)
		}
		if (authMethod === 'personal-access-token') {
			return NextResponse.json(
				{ error: 'Forbidden', docs: '/api' },
				{ status: 403 },
			)
		}

		const body = await request.json()
		const result = await updateSolutionForLesson(
			lessonId,
			ability,
			body,
			user.id,
			{ ability },
		)

		await log.info('api.lessons.solution.put.success', {
			userId: user?.id,
			lessonId,
			solutionId: result.id,
		})

		return NextResponse.json(sanitizeResourcePayload(result), { headers: corsHeaders })
	} catch (error) {
		if (error instanceof SolutionError) {
			await log.error('api.lessons.solution.put.error', {
				error: error.message,
				details: error.details,
				statusCode: error.statusCode,
				lessonId,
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
		await log.error('api.lessons.solution.put.failed', {
			error: error instanceof Error ? error.message : 'Unknown error',
			stack: error instanceof Error ? error.stack : undefined,
			lessonId,
		})
		return NextResponse.json(
			{ error: 'Internal server error' },
			{ status: 500, headers: corsHeaders },
		)
	}
}
export const PUT = withSkill(updateLessonSolutionHandler)

const createLessonSolutionHandler = async (
	request: NextRequest,
	{ params }: { params: Promise<{ lessonId: string }> },
) => {
	const { lessonId } = await params
	try {
		const { ability, authMethod, user } =
			await getUserAbilityForRequest(request)

		if (!user?.id) {
			await log.warn('api.lessons.solution.post.unauthorized', {
				userId: user?.id,
				lessonId,
			})
			return NextResponse.json(
				{ error: 'Unauthorized', docs: '/api' },
				{ status: 401 },
			)
		}
		if (authMethod === 'personal-access-token') {
			return NextResponse.json(
				{ error: 'Forbidden', docs: '/api' },
				{ status: 403 },
			)
		}

		const body = await request.json()
		const solution = await createSolutionForLesson(
			lessonId,
			ability,
			body,
			user.id,
			{ ability },
		)

		return NextResponse.json(sanitizeResourcePayload(solution), { headers: corsHeaders })
	} catch (error) {
		if (error instanceof SolutionError) {
			await log.error('api.lessons.solution.post.error', {
				error: error.message,
				details: error.details,
				statusCode: error.statusCode,
				lessonId,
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
		await log.error('api.lessons.solution.post.failed', {
			error: error instanceof Error ? error.message : 'Unknown error',
			stack: error instanceof Error ? error.stack : undefined,
			lessonId,
		})
		return NextResponse.json(
			{ error: 'Internal server error' },
			{ status: 500, headers: corsHeaders },
		)
	}
}
export const POST = withSkill(createLessonSolutionHandler)

const deleteLessonSolutionHandler = async (
	request: NextRequest,
	{ params }: { params: Promise<{ lessonId: string }> },
) => {
	const { lessonId } = await params
	try {
		const { ability, authMethod, user } =
			await getUserAbilityForRequest(request)

		if (!user?.id) {
			await log.warn('api.lessons.solution.post.unauthorized', {
				userId: user?.id,
				lessonId,
			})
			return NextResponse.json(
				{ error: 'Unauthorized', docs: '/api' },
				{ status: 401 },
			)
		}
		if (authMethod === 'personal-access-token') {
			return NextResponse.json(
				{ error: 'Forbidden', docs: '/api' },
				{ status: 403 },
			)
		}

		const solution = await deleteSolutionForLesson(lessonId, ability, user?.id)

		return NextResponse.json(sanitizeResourcePayload(solution), { headers: corsHeaders })
	} catch (error) {
		if (error instanceof SolutionError) {
			await log.error('api.lessons.solution.post.error', {
				error: error.message,
				details: error.details,
				statusCode: error.statusCode,
				lessonId,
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
		await log.error('api.lessons.solution.post.failed', {
			error: error instanceof Error ? error.message : 'Unknown error',
			stack: error instanceof Error ? error.stack : undefined,
			lessonId,
		})
		return NextResponse.json(
			{ error: 'Internal server error' },
			{ status: 500, headers: corsHeaders },
		)
	}
}
export const DELETE = withSkill(deleteLessonSolutionHandler)
