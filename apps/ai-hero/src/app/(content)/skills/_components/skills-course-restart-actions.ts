'use server'

import { createHmac, randomUUID } from 'node:crypto'
import { cookies, headers } from 'next/headers'

import { env } from '@/env.mjs'

import {
	SKILLS_COURSE_LESSON_ONE_RECOVERY_REQUESTED_EVENT,
	SKILLS_COURSE_RECOVERY_SOURCE,
	type SkillsCourseLessonOneRecoveryRequested,
	type SkillsCourseRecoverySource,
} from '@/inngest/events/skills-newsletter'
import { inngest } from '@/inngest/inngest.server'
import {
	isCourseRunning,
	readSkillsCourseProgress,
	readSentLesson,
} from '@/lib/skills-course/course-progress.server'
import {
	readRecoveryStanding,
	type RecoveryStanding,
} from '@/lib/skills-course/recovery-standing'
import { createRecoveryStandingReader } from '@/lib/skills-course/recovery-standing.server'
import { parseDrovrSignupDeliveryConfig } from '@/lib/subscriber-marketing/drovr-doi-signup'
import { requestDrovrDoiSignup } from '@/lib/subscriber-marketing/drovr-doi-signup.server'
import { parseOptInAttributionCookie } from '@/lib/subscriber-marketing/opt-in-attribution'
import { normalizeSkillsCourseRecoveryEmail } from '@/lib/subscriber-marketing/skills-course-recovery-token'
import { readSkillsCourseRecoveryToken } from '@/lib/subscriber-marketing/skills-course-recovery-token.server'
import { guardSubscribe } from '@/lib/subscribe-bot-defense.server'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'

import { SKILLS_FORM_ID } from './skills-newsletter-config'

const RECOVERY_LIST_TIMEOUT_MS = 4_000

type RecoveryIdentity = {
	email: string
	expectedKitSubscriberId?: string
	source: SkillsCourseRecoverySource
}

/**
 * Queues one durable lesson-one recovery without trusting Kit browser cookies,
 * unless there is nothing to send: then it says what they already have.
 */
export async function resendSkillsCourseLessonOne() {
	return recoverLessonOne(false)
}

/** No recipient or standing comes from the browser. */
export async function subscribeAgainForSkills() {
	return recoverLessonOne(true)
}

async function recoverLessonOne(resubscribe: boolean) {
	try {
		const identity = await resolveRecoveryIdentity()
		if (!identity) {
			return { success: false as const, reason: 'not-identified' as const }
		}

		const { email, expectedKitSubscriberId, source } = identity
		const standing = await resolveRecoveryStanding(
			email,
			expectedKitSubscriberId,
		)
		if (standing.state === 'unknown') throw new Error('Standing unavailable')
		if (standing.state === 'stopped') {
			if (standing.reason !== 'unsubscribed')
				return { success: false as const, reason: 'undeliverable' as const }
			if (!resubscribe)
				return {
					success: false as const,
					reason: 'unsubscribed' as const,
					courseOnly: standing.courseOnly,
				}
			// A mailed token can identify a course, but cannot authorize new mail
			// to a different account than the one currently signed in.
			if (source === SKILLS_COURSE_RECOVERY_SOURCE.signedRecoveryToken) {
				const session = await getServerAuthSession()
				const current = session?.session?.user?.email
				if (!current || normalizeSkillsCourseRecoveryEmail(current) !== email)
					return { success: false as const, reason: 'not-identified' as const }
			}
			return await requestConfirmation(email)
		}
		if (resubscribe)
			return { success: false as const, reason: 'standing-changed' as const }
		if (standing.state === 'not-found') {
			if (
				standing.reason === 'course-entry-not-found' ||
				(standing.reason === 'contact-not-found' && !expectedKitSubscriberId)
			)
				return await requestConfirmation(email)
			return { success: false as const, reason: 'not-identified' as const }
		}

		const { kitSubscriberId, contactId } = standing
		if (
			expectedKitSubscriberId &&
			kitSubscriberId !== expectedKitSubscriberId
		) {
			return { success: false as const, reason: 'not-identified' as const }
		}
		// drovr never sends a lesson twice, so asking again would send nothing.
		// Say what they already have instead of promising a copy.
		const progress = await readSkillsCourseProgress(contactId)
		if (progress === 'finished') {
			return { success: false as const, reason: 'finished' as const }
		}
		if (progress === 'unknown') throw new Error('Course progress unavailable')
		// A fresh opt-in changes today's standing, not permission for an old send.
		let sentAt = standing.drovrCourse?.sentAt
		if (
			!sentAt &&
			standing.previousCourseEnded &&
			!standing.drovrCourse?.pending &&
			!(
				standing.drovrCourse &&
				(await isCourseRunning(contactId, RECOVERY_LIST_TIMEOUT_MS))
			)
		) {
			const lesson = await readSentLesson(contactId, 1)
			if (lesson === 'unknown') throw new Error('Delivery unavailable')
			if (!lesson)
				return { success: false as const, reason: 'course-ended' as const }
			sentAt = lesson.at
		}
		if (sentAt) {
			return {
				success: false as const,
				reason: 'already-sent' as const,
				sentAt,
				running: await isCourseRunning(contactId, RECOVERY_LIST_TIMEOUT_MS),
			}
		}
		const requestId = randomUUID()
		const requestedAt = new Date().toISOString()
		const recoveryKey = createHmac('sha256', recoverySecret())
			.update(`skills-course-lesson-one-recovery:contact:${contactId}`)
			.digest('hex')
		const event: SkillsCourseLessonOneRecoveryRequested = {
			id: `skills-course-lesson-one-recovery:${requestId}`,
			name: SKILLS_COURSE_LESSON_ONE_RECOVERY_REQUESTED_EVENT,
			data: {
				requestId,
				recoveryKey,
				requestedAt,
				contactId,
				...(standing.drovrCourse && { drovrCourse: true }),
				...(kitSubscriberId && { kitSubscriberId }),
				source,
			},
		}
		await inngest.send(event)
		return { success: true as const }
	} catch {
		// Provider errors and tokens can contain customer identity. Keep both out.
		await log.error('skills.course.lesson_one_recovery_enqueue_failed', {
			outcome: 'not-queued',
		})
		return { success: false as const, reason: 'request-failed' as const }
	}
}

async function requestConfirmation(email: string) {
	if (!parseDrovrSignupDeliveryConfig(env))
		throw new Error('Signup unavailable')
	const [cookieStore, headerStore] = await Promise.all([cookies(), headers()])
	// The same bot guard and rate-limited drovr signup as the form.
	if (!(await guardSubscribe({ email }, headerStore))) {
		await requestDrovrDoiSignup({
			email,
			kitFormId: SKILLS_FORM_ID,
			page: headerStore.get('referer') ?? 'https://www.aihero.dev/skills',
			optInAttribution: parseOptInAttributionCookie(
				cookieStore.get('ft_attr')?.value,
			),
			entry: 'recovery',
		})
	}
	return {
		success: false as const,
		reason: 'confirmation-required' as const,
		confirmationUrl: '/confirm',
	}
}

async function resolveRecoveryIdentity(): Promise<RecoveryIdentity | null> {
	const token = await readSkillsCourseRecoveryToken().catch(() => null)
	if (token?.valid) {
		return {
			email: normalizeSkillsCourseRecoveryEmail(token.payload.email),
			expectedKitSubscriberId: token.payload.kitSubscriberId,
			source: SKILLS_COURSE_RECOVERY_SOURCE.signedRecoveryToken,
		}
	}

	const auth = await getServerAuthSession()
	const sessionEmail = auth?.session?.user?.email
	if (!sessionEmail) return null
	return {
		email: normalizeSkillsCourseRecoveryEmail(sessionEmail),
		source: SKILLS_COURSE_RECOVERY_SOURCE.authenticatedSession,
	}
}

async function resolveRecoveryStanding(
	email: string,
	expectedKitSubscriberId?: string,
): Promise<RecoveryStanding> {
	const standing = await readRecoveryStanding({
		email,
		expectedKitSubscriberId,
		reader: createRecoveryStandingReader(RECOVERY_LIST_TIMEOUT_MS),
		forReaderAnswer: true,
	})
	// No identity in the log line: state and reason only.
	await log.info('skills.course.lesson_one_recovery_standing', {
		state: standing.state,
		...('reason' in standing ? { reason: standing.reason } : {}),
	})
	return standing
}

function recoverySecret() {
	// No committed fallback (sec-037): a missing secret fails here.
	const secret = process.env.AI_HERO_VALUE_PATH_TOKEN_SECRET
	if (!secret) throw new Error('Recovery key is unavailable')
	return secret
}
