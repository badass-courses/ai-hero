import 'server-only'

import { z } from 'zod'

import { db } from '@/db'
import { DrizzleCaptureMarketingRepository } from '@/lib/subscriber-marketing/drizzle-capture-repository'
import { readDrovrContactActor } from '@/lib/subscriber-marketing/drovr-contact-actor'
import { readDrovrEmailDelivery } from '@/lib/subscriber-marketing/drovr-email-delivery'
import { readDrovrListState } from '@/lib/subscriber-marketing/drovr-list-state'
import { DROVR_READ_BUDGET_MS } from '@/lib/subscriber-marketing/drovr-opt-out-reader'
import { isDrovrOwnedIntent } from '@/lib/subscriber-marketing/drovr-ownership'
import {
	DROVR_AUTHORITY_TENANT_ID,
	DROVR_SKILLS_COURSE_JOURNEY_ID,
	drovrApiKeyForTenant,
} from '@/lib/subscriber-marketing/drovr-shadow-emitter'
import { resolveDrovrApiBaseUrl } from '@/lib/subscriber-marketing/drovr-unsubscribe-page'
import { valuePathIntentCompletedAt } from '@/lib/subscriber-marketing/value-path-completion'

import type { SentLesson } from './course-lessons'
import { coursePhase, courseStepIsCurrent } from './course-running'

const readLocalIntents = (contactId: string) =>
	new DrizzleCaptureMarketingRepository(
		db,
	).findValuePathEmailSideEffectIntentsByContact(contactId)

const PERSONAL = 'ai-hero-skills-workflow.email-'
const TEAM = 'ai-hero-skills-team-workflow.team-email-'
/** The last email of each path, sent after lesson 7. */
const LAST_EMAILS = [`${PERSONAL}7`, `${TEAM}7`]

/**
 * `unknown` means drovr didn't answer in time: promise nothing, and never say
 * the course is over.
 */
export type SkillsCourseProgress = 'finished' | 'not-finished' | 'unknown'

/** Whether someone has been sent the whole course. Read only, never throws. */
export async function readSkillsCourseProgress(
	contactId: string,
): Promise<SkillsCourseProgress> {
	const last = await findSentEmail(contactId, LAST_EMAILS)
	return last === 'unknown' ? last : last ? 'finished' : 'not-finished'
}

/**
 * When a lesson went out to someone, on either path, or `undefined` when it
 * hasn't. Read only, never throws.
 */
export async function readSentLesson(
	contactId: string,
	number: number,
	scope: 'current-course' | 'any-course' = 'current-course',
	readLocal = readLocalIntents,
	timeoutMs = 2_000,
): Promise<(SentLesson & { by: 'drovr' | 'ai-hero' }) | undefined | 'unknown'> {
	// Emails count from 0. The team path starts at lesson 2.
	const personal = `${PERSONAL}${number - 1}`
	const sent = await findSentEmail(
		contactId,
		number === 1 ? [personal] : [personal, `${TEAM}${number - 1}`],
		scope,
		readLocal,
		timeoutMs,
	)
	if (!sent || sent === 'unknown') return sent
	const { email, at, by } = sent
	const path = email === personal ? 'personal' : 'team'
	return { number, at, by, ...(number > 1 && { path }) }
}

/**
 * Whether drovr is still sending someone the course, so more lessons really
 * will come. False for anyone who stopped mail, whose address bounced or whose
 * course is stuck, and when drovr doesn't answer. Read only, never throws.
 */
export async function isCourseRunning(
	contactId: string,
	listTimeoutMs?: number,
): Promise<boolean> {
	return (await readCourseRunning(contactId, listTimeoutMs)) === true
}

/** Support must distinguish a failed read from a course that has stopped. */
export async function readCourseRunning(
	contactId: string,
	listTimeoutMs?: number,
	actorTimeoutMs = 2_000,
): Promise<boolean | 'unknown'> {
	try {
		const { baseUrl, apiKey } = drovrConfig()
		if (!baseUrl || !apiKey) return 'unknown'
		const [course, list] = await Promise.all([
			readDrovrContactActor({
				contactId,
				journeyId: DROVR_SKILLS_COURSE_JOURNEY_ID,
				config: { baseUrl, apiKey },
				timeoutMs: actorTimeoutMs,
			}),
			readDrovrListState({ contactId }, { baseUrl, apiKey }, listTimeoutMs),
		])
		if (!course.ok || !list || list.state === 'unknown') return 'unknown'
		if (!course.found) return false
		const phase = coursePhase(course.stateName)
		if (!phase) return 'unknown'
		return (
			phase === 'live' &&
			courseStepIsCurrent(course.dueAt) &&
			list.state === 'confirmed' &&
			!list.stops.some(({ scope }) =>
				['all', DROVR_SKILLS_COURSE_JOURNEY_ID].includes(scope),
			)
		)
	} catch {
		return 'unknown'
	}
}

const drovrConfig = () => ({
	baseUrl: resolveDrovrApiBaseUrl({
		DROVR_API_BASE_URL: process.env.DROVR_API_BASE_URL,
		DROVR_SHADOW_INGEST_URL: process.env.DROVR_SHADOW_INGEST_URL,
	}),
	apiKey: drovrApiKeyForTenant(DROVR_AUTHORITY_TENANT_ID),
})

// Email zero is shared. Email seven follows the seven lessons and isn't one.
const lessons = [
	{ email: `${PERSONAL}0`, number: 1 },
	...Array.from({ length: 6 }, (_, i) => [
		{ email: `${PERSONAL}${i + 1}`, number: i + 2, path: 'personal' as const },
		{ email: `${TEAM}${i + 1}`, number: i + 2, path: 'team' as const },
	]).flat(),
]

const batchReply = z.object({
	results: z
		.array(
			z.object({
				index: z.number().int(),
				contact: z.string(),
				journey: z.literal(DROVR_SKILLS_COURSE_JOURNEY_ID),
				status: z.enum(['projected', 'missing']),
				problem: z.null(),
				delivery: z.object({
					contactId: z.string(),
					journeyId: z.literal(DROVR_SKILLS_COURSE_JOURNEY_ID),
					email: z.string(),
					status: z.enum(['delivered', 'pending', 'not-routed', 'not-started']),
					deliveredAt: z.string().datetime({ offset: true }).nullable(),
				}),
			}),
		)
		.length(lessons.length),
})

/**
 * An actor can advance past a blocked send. Only delivery receipts count.
 * drovr's read-only get_contacts preserves input order and reports the same
 * facts as email-delivery, for both paths in one bounded request.
 */
export async function readLastLesson(
	contactId: string,
	hasDrovrCourse: boolean,
	readLocal = readLocalIntents,
): Promise<SentLesson | null | 'unknown'> {
	try {
		const { baseUrl, apiKey } = drovrConfig()
		if (!baseUrl || !apiKey) return 'unknown'
		const items = lessons.map(({ email }) => ({
			contact: contactId,
			journey: DROVR_SKILLS_COURSE_JOURNEY_ID,
			email,
		}))
		const response = await fetch(
			`${baseUrl.replace(/\/+$/, '')}/get_contacts`,
			{
				method: 'POST',
				headers: {
					authorization: `Bearer ${apiKey}`,
					'content-type': 'application/json',
				},
				body: JSON.stringify({ items }),
				signal: AbortSignal.timeout(DROVR_READ_BUDGET_MS),
				cache: 'no-store',
			},
		)
		if (!response.ok) return 'unknown'
		const { results } = batchReply.parse(await response.json())
		let latest: SentLesson | null = null
		for (const [index, row] of results.entries()) {
			const { email, ...lesson } = lessons[index]!
			const { delivery } = row
			if (
				row.index !== index ||
				row.contact !== contactId ||
				delivery.contactId !== contactId ||
				delivery.email !== email ||
				(delivery.status === 'delivered') !== (delivery.deliveredAt !== null)
			)
				return 'unknown'
			const at = delivery.deliveredAt
			if (at && (!latest || Date.parse(at) > Date.parse(latest.at)))
				latest = { ...lesson, at }
		}
		// The actor can be ahead of its receipt projection. Never fill a gap
		// in a drovr run from an older AI Hero course.
		if (
			latest ||
			hasDrovrCourse ||
			results.some(({ delivery }) => delivery.status === 'pending')
		)
			return latest

		const intents = await readLocal(contactId)
		for (const intent of intents) {
			if (intent.status !== 'completed' || isDrovrOwnedIntent(intent)) continue
			const lesson = lessons.find(
				({ email }) => email === intent.metadata.emailResourceId,
			)
			if (!lesson) continue
			const at = valuePathIntentCompletedAt(intent)
			if (!at) return 'unknown'
			if (!latest || Date.parse(at) > Date.parse(latest.at)) {
				const { email, ...details } = lesson
				latest = { ...details, at }
			}
		}
		return latest
	} catch {
		return 'unknown'
	}
}

/**
 * The first of these emails someone was sent.
 *
 * For progress, never count an earlier course against a new one in drovr.
 * Support asks whether a lesson ever went out, even before the new course.
 */
async function findSentEmail(
	contactId: string,
	emails: string[],
	scope: 'current-course' | 'any-course' = 'current-course',
	readLocal = readLocalIntents,
	timeoutMs = 2_000,
) {
	try {
		const config = drovrConfig()
		const reads = await Promise.all(
			emails.map(async (email) => ({
				email,
				read: await readDrovrEmailDelivery({
					contactId,
					email,
					config,
					timeoutMs,
				}),
			})),
		)
		const statuses = reads.map(({ read }) => read.ok && read.delivery.status)
		const delivered = reads[statuses.indexOf('delivered')]
		if (delivered?.read.ok) {
			const { deliveredAt } = delivered.read.delivery
			// drovr always says when. Without it there is nothing to tell them.
			return deliveredAt
				? { email: delivered.email, at: deliveredAt, by: 'drovr' as const }
				: 'unknown'
		}
		if (statuses.includes(false)) return 'unknown'
		if (
			scope === 'current-course' &&
			statuses.some((status) => status !== 'not-started')
		)
			return undefined

		const ours = await readLocal(contactId)
		for (const { status, completedAt, metadata } of ours) {
			const email = String(metadata.emailResourceId)
			const at = valuePathIntentCompletedAt({ completedAt, metadata })
			if (status === 'completed' && at && emails.includes(email))
				return { email, at, by: 'ai-hero' as const }
		}
		return undefined
	} catch {
		return 'unknown'
	}
}
