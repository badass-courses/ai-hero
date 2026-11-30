// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	cookie: vi.fn(),
	track: vi.fn(),
	push: vi.fn(),
	complete: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: null }) }))
vi.mock('@/hooks/use-cta-gate', () => ({
	useCtaGate: () => ({ subscriber: null }),
}))
vi.mock('@/lib/convertkit', () => ({ setSubscriberIdFromUrl: mocks.cookie }))
vi.mock('@/utils/analytics', () => ({ track: mocks.track }))
vi.mock('@/lib/cta/conversion-intent-actions', () => ({
	completeKnownConversionIntent: mocks.complete,
}))
vi.mock('@/convertkit', () => ({
	redirectUrlBuilder: () => '/confirm?ck_subscriber_id=42',
	SubscribeToConvertkitForm: ({
		onSuccess,
		inlineSurvey,
	}: {
		onSuccess: (sub: { id: number }, email?: string, offered?: true) => void
		inlineSurvey?: boolean
	}) => (
		<button
			type="button"
			onClick={() =>
				onSuccess({ id: 42 }, undefined, inlineSurvey ? true : undefined)
			}
		>
			Synthetic opt-in
		</button>
	),
}))

import { PostNewsletterForm } from '@/app/(content)/_components/post-newsletter-form'
import { PrimaryNewsletterCta } from '@/components/primary-newsletter-cta'
import { ListNewsletterForm } from '@/app/(content)/lists/[slug]/_components/list-newsletter-form'
import { NEWSLETTER_CONFIRMATION_COPY } from './signup-confirmation-copy'
import { SIGNUP_SURVEY_COPY } from './signup-survey-copy'

function withHost(
	test: (
		host: HTMLDivElement,
		root: ReturnType<typeof createRoot>,
	) => Promise<void>,
) {
	return async () => {
		vi.clearAllMocks()
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(null, { status: 204 })),
		)
		const host = document.createElement('div')
		document.body.append(host)
		const root = createRoot(host)
		try {
			await test(host, root)
		} finally {
			await act(async () => root.unmount())
			host.remove()
			vi.unstubAllGlobals()
		}
	}
}

it(
	'retains the former confirm route cookie effect and subscribed event on the opted-in primary placement',
	withHost(async (host, root) => {
		await act(async () => root.render(<PrimaryNewsletterCta inlineSurvey />))
		await act(async () => host.querySelector('button')?.click())
		expect(mocks.track).toHaveBeenCalledWith('subscribed', {})
		expect(mocks.cookie).toHaveBeenCalledTimes(1)
		expect(mocks.cookie).toHaveBeenCalledWith('42')
		expect(mocks.push).not.toHaveBeenCalled()
	}),
)

it(
	'queues one sanitized confirm view to the GA and Ads destinations only on the inline success path',
	withHost(async (host, root) => {
		vi.stubEnv('NEXT_PUBLIC_GOOGLE_ANALYTICS', 'G-TEST')
		vi.stubEnv('NEXT_PUBLIC_GOOGLE_ADS_ID', 'AW-TEST')
		const queue: unknown[][] = []
		vi.stubGlobal('dataLayer', queue)
		try {
			await act(async () => root.render(<PrimaryNewsletterCta key="off" />))
			await act(async () => host.querySelector('button')?.click())
			expect(queue).toHaveLength(0)
			await act(async () =>
				root.render(<PrimaryNewsletterCta key="on" inlineSurvey />),
			)
			await act(async () => host.querySelector('button')?.click())
			expect(queue.map((command) => Array.from(command))).toEqual([
				[
					'event',
					'page_view',
					{
						page_location: `${window.location.origin}/confirm`,
						send_to: 'G-TEST,AW-TEST',
					},
				],
			])
		} finally {
			vi.unstubAllEnvs()
		}
	}),
)

it(
	'a new or custom primary placement is not opted in by default',
	withHost(async (host, root) => {
		await act(async () => root.render(<PrimaryNewsletterCta />))
		await act(async () => host.querySelector('button')?.click())
		expect(mocks.cookie).not.toHaveBeenCalled()
		expect(mocks.push).toHaveBeenCalledWith('/confirm?ck_subscriber_id=42')
	}),
)

it(
	'makes no survey request on mount or submit when the server says off',
	withHost(async (host, root) => {
		mocks.complete.mockResolvedValue({
			success: true,
			confirmationRequired: true,
		})
		await act(async () =>
			root.render(<ListNewsletterForm knownIdentity inlineSurvey={false} />),
		)
		await act(async () => host.querySelector('button')?.click())
		expect(fetch).not.toHaveBeenCalled()
		expect(host.textContent).toContain(NEWSLETTER_CONFIRMATION_COPY)
		expect(host.textContent).not.toContain('Question 1 of 3')
		expect(mocks.complete).toHaveBeenCalledWith({
			intent: { kind: 'newsletter' },
			surface: 'list-closing',
		})
	}),
)

it.each([
	[false, 'You’re on the list.'],
	[true, SIGNUP_SURVEY_COPY.confirmationRequired],
])(
	'keeps the right one-click success copy (confirmationRequired=%s) on both Post and List',
	(confirmationRequired, expected) =>
		withHost(async (host, root) => {
			mocks.complete.mockResolvedValue({
				success: true,
				confirmationRequired,
				surveyToken: 'synthetic-token',
			})
			for (const [Form, surface] of [
				[ListNewsletterForm, 'list-closing'],
				[PostNewsletterForm, 'post-closing'],
			] as const) {
				await act(async () =>
					root.render(<Form key={surface} knownIdentity inlineSurvey />),
				)
				await act(async () => host.querySelector('button')?.click())
				expect(mocks.complete).toHaveBeenLastCalledWith({
					intent: { kind: 'newsletter' },
					surface,
					offerSignupSurvey: true,
				})
				expect(host.textContent).toContain(expected)
				expect(host.textContent?.includes(SIGNUP_SURVEY_COPY.inboxHelp)).toBe(
					confirmationRequired,
				)
				expect(host.textContent).toContain(SIGNUP_SURVEY_COPY.questions[1])
			}
		})(),
)
