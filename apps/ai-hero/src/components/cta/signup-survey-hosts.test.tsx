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

import { PrimaryNewsletterCta } from '@/components/primary-newsletter-cta'
import { ListNewsletterForm } from '@/app/(content)/lists/[slug]/_components/list-newsletter-form'
import { NEWSLETTER_CONFIRMATION_COPY } from './signup-survey-copy'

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
		expect(host.textContent).toContain('Check your inbox to confirm.')
		expect(host.textContent).not.toContain(NEWSLETTER_CONFIRMATION_COPY)
		expect(mocks.complete).toHaveBeenCalledWith({
			intent: { kind: 'newsletter' },
			surface: 'list-closing',
		})
	}),
)

it.each([
	[false, 'You’re on the list.'],
	[true, NEWSLETTER_CONFIRMATION_COPY],
])(
	'keeps the right one-click list success copy (confirmationRequired=%s)',
	(confirmationRequired, expected) =>
		withHost(async (host, root) => {
			mocks.complete.mockResolvedValue({
				success: true,
				confirmationRequired,
				surveyToken: 'synthetic-token',
			})
			await act(async () =>
				root.render(<ListNewsletterForm knownIdentity inlineSurvey />),
			)
			await act(async () => host.querySelector('button')?.click())
			expect(mocks.complete).toHaveBeenCalledWith({
				intent: { kind: 'newsletter' },
				surface: 'list-closing',
				offerSignupSurvey: true,
			})
			expect(host.textContent).toContain(expected)
			expect(host.textContent).toContain('What do you most want help with?')
		})(),
)
