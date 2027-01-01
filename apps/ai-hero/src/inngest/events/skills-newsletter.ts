import type { DeadlineTimeZoneEvidence } from '@/lib/subscriber-marketing/course-sequence-exhaustion'
import type { OptInAttribution } from '@/lib/subscriber-marketing/opt-in-attribution'

export const SKILLS_NEWSLETTER_SUBSCRIBED_EVENT =
	'skills-newsletter/subscribed' as const
export const SKILLS_COURSE_LESSON_ONE_RECOVERY_REQUESTED_EVENT =
	'skills-course/lesson-one-recovery.requested' as const
export const SKILLS_COURSE_RECOVERY_SOURCE = {
	authenticatedSession: 'authenticated-session',
	signedRecoveryToken: 'signed-recovery-token',
} as const

export type SkillsCourseRecoverySource =
	(typeof SKILLS_COURSE_RECOVERY_SOURCE)[keyof typeof SKILLS_COURSE_RECOVERY_SOURCE]

export type SkillsNewsletterSubscribed = {
	name: typeof SKILLS_NEWSLETTER_SUBSCRIBED_EVENT
	data: {
		contactId?: never
		kitSubscriberId: string
		email: string
		name?: string
		formId: number
		source: string
		subscribedAt: string
		deadlineTimeZone?: DeadlineTimeZoneEvidence
		signupGapLiveness?: {
			workSeen: number
			workDone: number
			oldestUnservedAgeHours: number | null
			oldestUnservedAt: string | null
		}
		optInAttribution?: OptInAttribution
	}
}

export type OwnedSkillsNewsletterSubscribed = {
	name: typeof SKILLS_NEWSLETTER_SUBSCRIBED_EVENT
	data: Omit<
		SkillsNewsletterSubscribed['data'],
		'contactId' | 'kitSubscriberId'
	> & {
		contactId: string
		kitSubscriberId?: string
		signedInUserId?: string
		page?: string
	}
}

export type SkillsCourseLessonOneRecoveryRequested = {
	id: string
	name: typeof SKILLS_COURSE_LESSON_ONE_RECOVERY_REQUESTED_EVENT
	data: {
		/** Safe operator correlation value. It is not derived from customer data. */
		requestId: string
		/** Stable HMAC used for durable idempotency without exposing customer data. */
		recoveryKey: string
		requestedAt: string
		/** A course can exist in drovr without any local ownership event. */
		drovrCourse?: boolean
		source: SkillsCourseRecoverySource
	} & (
		| { contactId: string; kitSubscriberId?: string }
		// Recovery requests queued before contact-based lookup.
		| { contactId?: never; kitSubscriberId: string }
	)
}
