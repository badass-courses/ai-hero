import { db } from '@/db'
import {
	contentResource,
	contentResourceResource,
	questionResponse,
} from '@/db/schema'
import { persistSurveyAnswers } from '@/lib/survey-answer-persistence'
import { readVerifiedLinkSubscriber } from '@/lib/survey-link-identity'
import { log } from '@/server/logger'
import { createTRPCRouter, publicProcedure } from '@/trpc/api/trpc'
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'

const CHECKOUT_SURVEY_SLUG = 'checkout-decision-source'
const CHECKOUT_SURVEY_ID = 'survey-checkout-decision-source'
const CHECKOUT_SURVEY_QUESTION_SLUG = 'what-helped-you-decide-to-join'
const CHECKOUT_SURVEY_QUESTION_ID = 'question-what-helped-you-decide-to-join'
const isCheckoutSurvey = (surveyId: string) =>
	surveyId === CHECKOUT_SURVEY_SLUG || surveyId === CHECKOUT_SURVEY_ID
const CHECKOUT_SURVEY_CHOICES = [
	{ answer: 'matts_youtube', label: "Matt's YouTube" },
	{ answer: 'matts_x', label: "Matt's X or Twitter" },
	{ answer: 'github', label: 'GitHub' },
	{ answer: 'google_search', label: 'Google search' },
	{ answer: 'podcast_newsletter', label: 'Podcast or newsletter' },
	{ answer: 'coworker_friend', label: 'Coworker or friend' },
	{ answer: 'email_announcement', label: 'Email announcement' },
	{ answer: 'other', label: 'Other' },
]

async function ensureCheckoutSurveyResources(createdById: string) {
	const existingSurvey = await db.query.contentResource.findFirst({
		where: and(
			eq(contentResource.type, 'survey'),
			sql`JSON_EXTRACT(${contentResource.fields}, '$.slug') = ${CHECKOUT_SURVEY_SLUG}`,
		),
	})

	const surveyId = existingSurvey?.id || CHECKOUT_SURVEY_ID

	if (!existingSurvey) {
		try {
			await db.insert(contentResource).values({
				id: CHECKOUT_SURVEY_ID,
				type: 'survey',
				createdById,
				fields: {
					title: 'Checkout decision source',
					slug: CHECKOUT_SURVEY_SLUG,
					state: 'published',
					visibility: 'unlisted',
				},
			})
		} catch (error) {
			await log.warn('checkout.survey.ensure.survey.insert.skipped', {
				error: error instanceof Error ? error.message : String(error),
			})
		}
	}

	const existingQuestion = await db.query.contentResource.findFirst({
		where: and(
			eq(contentResource.type, 'question'),
			sql`JSON_EXTRACT(${contentResource.fields}, '$.slug') = ${CHECKOUT_SURVEY_QUESTION_SLUG}`,
		),
	})

	const questionId = existingQuestion?.id || CHECKOUT_SURVEY_QUESTION_ID

	if (!existingQuestion) {
		try {
			await db.insert(contentResource).values({
				id: CHECKOUT_SURVEY_QUESTION_ID,
				type: 'question',
				createdById,
				fields: {
					slug: CHECKOUT_SURVEY_QUESTION_SLUG,
					question: 'What helped you decide to join?',
					type: 'multiple-choice',
					choices: CHECKOUT_SURVEY_CHOICES,
					required: false,
					shuffleChoices: false,
					allowMultiple: false,
				},
			})
		} catch (error) {
			await log.warn('checkout.survey.ensure.question.insert.skipped', {
				error: error instanceof Error ? error.message : String(error),
			})
		}
	}

	const existingRelation = await db.query.contentResourceResource.findFirst({
		where: and(
			eq(contentResourceResource.resourceOfId, surveyId),
			eq(contentResourceResource.resourceId, questionId),
		),
	})

	if (!existingRelation) {
		try {
			await db.insert(contentResourceResource).values({
				resourceOfId: surveyId,
				resourceId: questionId,
				position: 0,
				metadata: { source: 'checkout-survey-auto-ensure' },
			})
		} catch (error) {
			await log.warn('checkout.survey.ensure.relation.insert.skipped', {
				surveyId,
				questionId,
				error: error instanceof Error ? error.message : String(error),
			})
		}
	}

	return { surveyId, questionId }
}

const surveyLinkSchema = z.object({
	subscriberId: z.string().optional(),
	shKit: z.string().optional(),
})

async function resolveSurveyWriter(
	session: { user?: { id?: string | null; email?: string | null } | null } | null,
	link?: z.infer<typeof surveyLinkSchema>,
) {
	if (session?.user?.id) {
		return {
			userId: session.user.id,
			identityEmail: session.user.email ?? null,
			emailListSubscriberId: null,
		}
	}

	if (!link?.shKit) return null
	const subscriber = await readVerifiedLinkSubscriber({
		...link,
		route: '/survey',
	})
	if (!subscriber?.email_address) return null
	const user = await db.query.users.findFirst({
		where: (users, { eq }) => eq(users.email, subscriber.email_address),
	})
	return {
		userId: user?.id ?? null,
		identityEmail: subscriber.email_address,
		emailListSubscriberId: String(subscriber.id),
	}
}

export const convertkitRouter = createTRPCRouter({
	answerSurveyMultiple: publicProcedure
		.input(
			z.object({
				answers: z.record(z.string(), z.any()),
				surveyId: z.string().optional(),
				link: surveyLinkSchema.optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const writer = await resolveSurveyWriter(ctx.session, input.link)
			if (
				!writer ||
				!input.surveyId ||
				(isCheckoutSurvey(input.surveyId) && !ctx.session?.user?.id)
			) return { success: false, storedInDb: false }

			try {
				await persistSurveyAnswers({
					database: db,
					logger: log,
					surveySlug: input.surveyId,
					answers: input.answers,
					...writer,
				})
				return { success: true, storedInDb: true }
			} catch (error) {
				await log.error('survey.answers.save.failed', {
					error: error instanceof Error ? error.message : String(error),
					surveySlug: input.surveyId,
					userId: writer.userId,
				})
				return { success: false, storedInDb: false }
			}
		}),
	/**
	 * Returns the signed-in buyer's own saved checkout survey answer.
	 *
	 * @remarks Kit cookies carry no authority to read a local response.
	 *
	 * @returns `{ answered: boolean, answer: string | null }`.
	 */
	checkoutSurveyAnswer: publicProcedure.query(async ({ ctx }) => {
		const session = ctx.session
		let userId = session?.user?.id || null
		const sessionEmail = session?.user?.email || null

		if (!userId && sessionEmail) {
			const existingUser = await db.query.users.findFirst({
				where: (users, { eq }) => eq(users.email, sessionEmail),
			})
			if (existingUser) {
				userId = existingUser.id
			}
		}

		if (!userId) {
			return { answered: false, answer: null }
		}

		const response = await db.query.questionResponse.findFirst({
			where: and(
				inArray(questionResponse.surveyId, [
					CHECKOUT_SURVEY_ID,
					CHECKOUT_SURVEY_SLUG,
				]),
				inArray(questionResponse.questionId, [
					CHECKOUT_SURVEY_QUESTION_ID,
					CHECKOUT_SURVEY_QUESTION_SLUG,
				]),
				isNull(questionResponse.deletedAt),
				eq(questionResponse.userId, userId),
			),
			orderBy: desc(questionResponse.createdAt),
		})

		const answer =
			typeof response?.fields?.answer === 'string'
				? response.fields.answer
				: null

		return { answered: Boolean(answer), answer }
	}),
	/**
	 * Saves the signed-in buyer's own checkout answer as a local response.
	 *
	 * @remarks Replaces `answerSurvey` for the buy button. No Kit read and no
	 * Kit field write: the answer also travels on the checkout form as
	 * `selfReportedSource`, which is what purchase attribution reads.
	 */
	answerCheckoutSurvey: publicProcedure
		.input(
			z.object({
				answer: z.enum(
					CHECKOUT_SURVEY_CHOICES.map(({ answer }) => answer) as [
						string,
						...string[],
					],
				),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const writer = await resolveSurveyWriter(ctx.session)
			if (!writer?.userId) return { success: false, storedInDb: false }

			await ensureCheckoutSurveyResources(writer.userId)

			try {
				await persistSurveyAnswers({
					database: db,
					logger: log,
					surveySlug: CHECKOUT_SURVEY_SLUG,
					answers: { [CHECKOUT_SURVEY_QUESTION_SLUG]: input.answer },
					eventPrefix: 'survey.answer',
					...writer,
				})
			} catch (error) {
				await log.error('checkout.survey.answer.save.failed', {
					error: error instanceof Error ? error.message : String(error),
					userId: writer.userId,
				})
				return { success: false, storedInDb: false }
			}

			return { success: true, storedInDb: true }
		}),
	answerSurvey: publicProcedure
		.input(
			z.object({
				question: z.string(),
				answer: z.string(),
				surveyId: z.string().optional(),
				link: surveyLinkSchema.optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const writer = await resolveSurveyWriter(ctx.session, input.link)
			if (!writer || !input.surveyId || !input.question || !input.answer.trim()) {
				return { success: false, storedInDb: false }
			}

			// User-owned checkout responses always need the signed-in buyer.
			if (isCheckoutSurvey(input.surveyId)) {
				if (!ctx.session?.user?.id) return { success: false, storedInDb: false }
				await ensureCheckoutSurveyResources(ctx.session.user.id)
			}

			try {
				await persistSurveyAnswers({
					database: db,
					logger: log,
					surveySlug: input.surveyId,
					answers: { [input.question]: input.answer },
					eventPrefix: 'survey.answer',
					...writer,
				})
				return { success: true, storedInDb: true }
			} catch (error) {
				await log.error('survey.answer.save.failed', {
					error: error instanceof Error ? error.message : String(error),
					surveySlug: input.surveyId,
					questionSlug: input.question,
					userId: writer.userId,
				})
				return { success: false, storedInDb: false }
			}
		}),
})
