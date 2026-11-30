'use client'

import { useState, type ReactNode } from 'react'
import {
	PostNewsletterCell,
	PostNewsletterCellSkeleton,
} from '@/app/(content)/_components/post-related-newsletter'
import { useCtaGate } from '@/hooks/use-cta-gate'
import { isOnEmailList } from '@/lib/cta-gating'
import { useSession } from 'next-auth/react'

/**
 * Reader-dependent half of an article's closing grid. Subscriber and session
 * checks run after hydration so the shared post HTML remains prerenderable.
 */
export function PostClosingNewsletter({
	postSlug,
	subscriberCount,
	inlineSurvey = false,
}: {
	postSlug: string
	/** Server-rendered `<SubscriberCount />`, passed through to the cell. */
	subscriberCount: ReactNode
	inlineSurvey?: boolean
}) {
	const [surveyStarted, setSurveyStarted] = useState(false)
	const [oneClickPending, setOneClickPending] = useState(false)
	const keepCell = surveyStarted || oneClickPending
	const { subscriber, isResolved } = useCtaGate()
	const { data: session, status: sessionStatus } = useSession()

	if (!keepCell && (!isResolved || sessionStatus === 'loading')) {
		return <PostNewsletterCellSkeleton />
	}

	if (!keepCell && isOnEmailList(subscriber)) return null

	return (
		<PostNewsletterCell
			inlineSurvey={inlineSurvey}
			onSurveyStarted={() => setSurveyStarted(true)}
			onOneClickPendingChange={inlineSurvey ? setOneClickPending : undefined}
			subscriberCount={subscriberCount}
			trackParams={{ post: postSlug, location: 'post' }}
			knownIdentity={
				oneClickPending ||
				subscriber?.hasIdentity === true ||
				Boolean(session?.user?.email)
			}
		/>
	)
}
