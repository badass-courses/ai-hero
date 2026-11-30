// @vitest-environment happy-dom
import {
	act,
	Children,
	isValidElement,
	type ReactNode,
	type ReactElement,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	SIGNUP_SURVEY_HEADER,
	SIGNUP_SURVEY_PLACEMENT_HEADER,
	SIGNUP_SURVEY_PATH,
} from '@/lib/signup-survey/contract'
import {
	NEWSLETTER_CONFIRMATION_COPY,
	SIGNUP_SURVEY_COPY as copy,
} from '@/components/cta/signup-survey-copy'
import { SignupSurveyAvailability } from '@/components/cta/signup-survey-availability'
import { isPlainNewsletterAsk } from '@/lib/subscriber-marketing/drovr-doi-signup'

const mocks = vi.hoisted(() => ({ post: vi.fn(), fetch: vi.fn() }))
vi.mock('axios', () => ({ default: { post: mocks.post } }))
vi.mock('@/hooks/use-subscribe-bot-protection', () => ({
	useSubscribeBotProtection: () => async () => undefined,
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: null }) }))
vi.mock('@/hooks/use-cta-gate', () => ({
	useCtaGate: () => ({ isResolved: true, subscriber: null }),
}))
vi.mock('@/components/layout-client', () => ({ default: () => null }))
vi.mock('@/components/navigation/hub-layout', () => ({ HubLayout: () => null }))
vi.mock('@/components/c5-sale-secondary-link', () => ({
	C5SaleSecondaryLink: () => null,
}))
vi.mock('@/components/c5-sale-cta', () => ({ C5SaleCta: () => null }))
vi.mock('@/components/c5-sale-switch', () => ({ C5SaleSwitch: () => null }))
vi.mock('@/components/landing/hero-shader', () => ({ HeroShader: () => null }))
vi.mock('@/components/subscriber-count', () => ({
	PrimaryNewsletterTitle: () => 'Synthetic newsletter',
}))
vi.mock('@/components/share', () => ({ Share: () => null }))
vi.mock('@/components/content-read-tracker', () => ({
	ContentReadTracker: () => null,
}))
vi.mock('@/lib/structured-data', () => ({
	DictionaryStructuredData: () => null,
	DictionaryEntryStructuredData: () => null,
}))
vi.mock('@/utils/compile-mdx', () => ({ compileMDX: vi.fn() }))
vi.mock('@/lib/ai-coding-dictionary', () => {
	const entry = { slug: 'fixture', title: 'Fixture', rawBody: '', body: '' }
	return {
		AI_CODING_DICTIONARY_TITLE: 'Fixture dictionary',
		AI_CODING_DICTIONARY_DESCRIPTION: 'Fixture dictionary',
		getAiCodingDictionary: async () => ({ entries: [entry], sections: [] }),
		getAiCodingDictionaryEntry: async () => entry,
		getAiCodingDictionaryOgImageUrl: () => 'https://example.test/og',
	}
})
vi.mock('@/lib/signup-survey/availability.server', () => ({
	signupSurveyAvailableOnServer: vi.fn(),
}))
vi.mock('@/lib/convertkit', () => ({ setSubscriberIdFromUrl: vi.fn() }))
vi.mock('@/utils/analytics', () => ({ track: vi.fn() }))
vi.mock('@/lib/cta/conversion-intent-actions', () => ({
	completeKnownConversionIntent: vi.fn(),
	finalizeAnonymousConversionIntent: vi.fn(),
}))

vi.mock('@/components/navigation/ask-ai-hero-bot-card', () => ({
	AskAIHeroBotCard: () => null,
}))
vi.mock('@/components/navigation/map-toc', () => ({
	MapQuestionGrid: () => null,
}))
vi.mock('@/components/skills/skill-card', () => ({ SkillCard: () => null }))

import { MapPage } from '@/app/learn/_components/map-page'
import { PrimaryNewsletterCta } from '@/components/primary-newsletter-cta'
import { signupSurveyAvailableOnServer } from '@/lib/signup-survey/availability.server'
import NewsletterPage from '@/app/(email-list)/newsletter/page'
import DictionaryPage from '@/app/(content)/ai-coding-dictionary/page'
import DictionaryEntryPage from '@/app/(content)/ai-coding-dictionary/[slug]/page'
import { PostNewsletterForm } from '@/app/(content)/_components/post-newsletter-form'
import { ListNewsletterForm } from '@/app/(content)/lists/[slug]/_components/list-newsletter-form'
import { SubscribeToConvertkitForm } from './convertkit-subscribe-form'

const subscriber = { id: 42, email_address: 'reader@example.test', fields: {} }
let root: Root
let container: HTMLDivElement

beforeEach(() => {
	vi.resetAllMocks()
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	vi.stubGlobal('fetch', mocks.fetch)
	vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
	mocks.fetch.mockImplementation(
		async () => new Response(null, { status: 204 }),
	)
	container = document.createElement('div')
	document.body.append(container)
	root = createRoot(container)
})

afterEach(async () => {
	await act(async () => root.unmount())
	container.remove()
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

function button(text: string) {
	const result = Array.from(container.querySelectorAll('button')).find(
		(node) => node.textContent?.trim() === text,
	)
	if (!result) throw new Error(`Missing button ${text}`)
	return result
}

async function input(
	element: HTMLInputElement | HTMLTextAreaElement,
	value: string,
) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(element),
			'value',
		)?.set?.call(element, value)
		element.dispatchEvent(new Event('input', { bubbles: true }))
	})
}

async function submit() {
	const email = container.querySelector('input[type=email]')
	if (!(email instanceof HTMLInputElement)) throw new Error('No email form')
	await input(email, subscriber.email_address)
	await act(async () =>
		email.form?.dispatchEvent(
			new Event('submit', { bubbles: true, cancelable: true }),
		),
	)
}

function requests(action: string) {
	return mocks.fetch.mock.calls
		.filter(([, args]) => args?.method === 'POST')
		.map(([, args]) => JSON.parse(args.body))
		.filter((event) => event.action === action)
}

// Resolve the page's actual server placement, then mount its real client
// form. Ignore unrelated page shells, data and streaming in this test.
function pageForm(node: ReactNode, enabled: boolean): ReactNode {
	for (const child of Children.toArray(node)) {
		if (!isValidElement(child)) continue
		if (child.type === PrimaryNewsletterCta) return child
		if (child.type === SignupSurveyAvailability) {
			return (
				child as ReactElement<{
					children: (enabled: boolean) => ReactNode
				}>
			).props.children(enabled)
		}
		const nested = pageForm(
			(child.props as { children?: ReactNode }).children,
			enabled,
		)
		if (nested) return nested
	}
	return null
}

it.each([
	[
		'newsletter (no custom success handler)',
		'newsletter',
		(on: boolean) => {
			vi.mocked(signupSurveyAvailableOnServer).mockResolvedValue(on)
			return NewsletterPage().then((page) => pageForm(page, on))
		},
		undefined,
	],
	[
		'learn bookend',
		'learn-bookend',
		(on: boolean) =>
			pageForm(MapPage({ goalSections: [], whatsNew: [], tocItems: [] }), on),
		undefined,
	],
	[
		'dictionary index',
		'dictionary-index',
		(on: boolean) => DictionaryPage().then((page) => pageForm(page, on)),
		'aihero_dictionary_page',
	],
	[
		'dictionary entry',
		'dictionary-entry',
		(on: boolean) =>
			DictionaryEntryPage({
				params: Promise.resolve({ slug: 'fixture' }),
			}).then((page) => pageForm(page, on)),
		'aihero_dictionary_entry',
	],
	[
		'post closing',
		'post-closing',
		(on: boolean) => <PostNewsletterForm inlineSurvey={on} />,
		'aihero_post_closing',
	],
	[
		'list closing',
		'list-closing',
		(on: boolean) => <ListNewsletterForm inlineSurvey={on} />,
		'aihero_list_closing',
	],
] as const)(
	'posts a plain newsletter ask and offers the survey on %s',
	async (_, expectedPlacement, renderForm, source) => {
		mocks.post.mockImplementation(async (_url, body, config) => ({
			data: subscriber,
			headers:
				config?.headers?.[SIGNUP_SURVEY_HEADER] === '1' &&
				isPlainNewsletterAsk(body.fields)
					? { [SIGNUP_SURVEY_HEADER]: 'token' }
					: {},
		}))
		for (const enabled of [false, true]) {
			const placement = await renderForm(enabled)
			expect(placement).toBeTruthy()
			await act(async () =>
				root.render(<div key={String(enabled)}>{placement}</div>),
			)
			await submit()
			const [, payload, config] = mocks.post.mock.calls.at(-1)!
			expect(payload.fields?.source).toBe(source)
			expect(isPlainNewsletterAsk(payload.fields)).toBe(true)
			expect(config?.headers?.[SIGNUP_SURVEY_PLACEMENT_HEADER]).toBe(
				enabled ? expectedPlacement : undefined,
			)
			expect(config?.headers?.[SIGNUP_SURVEY_HEADER]).toBe(
				enabled ? '1' : undefined,
			)
			expect(container.textContent?.includes(copy.questions[1])).toBe(enabled)
			if (!enabled) expect(mocks.fetch).not.toHaveBeenCalled()
		}
	},
)

describe('the email form and its inline survey', () => {
	it('keeps the existing successful form and callback when the server offers no survey', async () => {
		mocks.post.mockResolvedValue({ data: subscriber })
		const onSuccess = vi.fn()
		await act(async () =>
			root.render(
				<SubscribeToConvertkitForm
					inlineSurvey={false}
					onSuccess={onSuccess}
					successMessage="Old success"
				/>,
			),
		)
		await submit()
		expect(container.textContent).toContain('Old success')
		expect(container.querySelector('input[type=email]')).not.toBeNull()
		expect(container.textContent).not.toContain(NEWSLETTER_CONFIRMATION_COPY)
		expect(onSuccess).toHaveBeenCalledTimes(1)
		expect(onSuccess).toHaveBeenCalledWith(subscriber, subscriber.email_address)
		expect(mocks.fetch).not.toHaveBeenCalled()
		expect(mocks.post).toHaveBeenCalledWith(expect.any(String), {
			email: subscriber.email_address,
			name: '',
			fields: undefined,
		})
	})

	it('shows Q1 only after signup, submits on tap once, skips Q2 and saves Q3', async () => {
		mocks.post.mockResolvedValue({
			data: subscriber,
			headers: { [SIGNUP_SURVEY_HEADER]: 'offered-token' },
		})
		const onSuccess = vi.fn()
		await act(async () =>
			root.render(
				<SubscribeToConvertkitForm inlineSurvey onSuccess={onSuccess} />,
			),
		)
		expect(container.textContent).not.toContain(copy.questions[1])
		await submit()
		expect(onSuccess).toHaveBeenCalledTimes(1)
		expect(onSuccess).toHaveBeenCalledWith(
			subscriber,
			subscriber.email_address,
			true,
		)
		expect(container.querySelector('input[type=email]')).toBeNull()
		expect(container.textContent).toContain(NEWSLETTER_CONFIRMATION_COPY)
		expect(document.activeElement?.textContent).toBe(copy.questions[1])
		await act(async () => {
			const option = button(copy.roles.team_workflows)
			option.click()
			option.click()
		})
		expect(document.activeElement?.textContent).toBe(copy.questions[2])
		await act(async () => button(copy.skip).click())
		expect(document.activeElement?.textContent).toBe(copy.questions[3])
		const field = container.querySelector('textarea')
		if (!field) throw new Error('No free-text field')
		expect(
			document.getElementById(field.getAttribute('aria-labelledby')!)
				?.textContent,
		).toBe(copy.questions[3])
		await input(field, 'A synthetic answer')
		await act(async () => button(copy.finish).click())
		expect(container.textContent).toContain(copy.thanks)
		expect(container.querySelectorAll('[role=status]')).toHaveLength(1)
		expect(document.activeElement?.textContent).toBe(
			NEWSLETTER_CONFIRMATION_COPY,
		)
		expect(container.textContent).toContain(NEWSLETTER_CONFIRMATION_COPY)
		expect(requests('shown').map(({ step }) => step)).toEqual([1, 2, 3])
		expect(requests('skipped')).toEqual([{ action: 'skipped', step: 2 }])
		expect(requests('answered')).toEqual([
			{ action: 'answered', step: 1, role: 'team_workflows' },
			{ action: 'answered', step: 3, text: 'A synthetic answer' },
		])
		expect(mocks.fetch).toHaveBeenCalledWith(
			SIGNUP_SURVEY_PATH,
			expect.objectContaining({
				headers: expect.objectContaining({
					[SIGNUP_SURVEY_HEADER]: 'offered-token',
				}),
			}),
		)
	})

	it.each([404, 503])(
		'quietly closes on flag rollback or a second service failure (%s)',
		async (status) => {
			mocks.post.mockResolvedValue({
				data: subscriber,
				headers: { [SIGNUP_SURVEY_HEADER]: 'token' },
			})
			await act(async () =>
				root.render(<SubscribeToConvertkitForm inlineSurvey />),
			)
			await submit()
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
			try {
				mocks.fetch.mockImplementation(
					async () =>
						new Response(null, { status, headers: { 'Retry-After': '2' } }),
				)
				await act(async () => button(copy.roles.team_workflows).click())
				await act(async () => vi.advanceTimersByTimeAsync(1999))
				expect(requests('answered')).toHaveLength(1)
				await act(async () => vi.advanceTimersByTimeAsync(1))
				expect(requests('answered')).toHaveLength(status === 404 ? 1 : 2)
				expect(container.textContent).toContain(NEWSLETTER_CONFIRMATION_COPY)
				expect(container.textContent).not.toContain(copy.saveFailed)
				expect(container.querySelector('h3')).toBeNull()
			} finally {
				vi.useRealTimers()
			}
		},
	)

	it('keeps retrying a 425 until a slow Kit identity becomes ready', async () => {
		mocks.post.mockResolvedValue({
			data: subscriber,
			headers: { [SIGNUP_SURVEY_HEADER]: 'token' },
		})
		await act(async () =>
			root.render(<SubscribeToConvertkitForm inlineSurvey />),
		)
		await submit()
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
		try {
			const readyAt = Date.now() + 14_000
			mocks.fetch.mockImplementation(
				async () =>
					new Response(null, { status: Date.now() >= readyAt ? 204 : 425 }),
			)
			await act(async () => button(copy.roles.team_workflows).click())
			await act(async () => vi.advanceTimersByTimeAsync(15_000))
			expect(container.textContent).toContain(copy.questions[2])
			expect(requests('answered')).toHaveLength(7)
		} finally {
			vi.useRealTimers()
		}
	})

	it.each(['pagehide', 'visibilitychange'])(
		'stops 425 retries on %s',
		async (event) => {
			mocks.post.mockResolvedValue({
				data: subscriber,
				headers: { [SIGNUP_SURVEY_HEADER]: 'token' },
			})
			await act(async () =>
				root.render(<SubscribeToConvertkitForm inlineSurvey />),
			)
			await submit()
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			const visibility = vi.mocked(
				Object.getOwnPropertyDescriptor(document, 'visibilityState')!.get!,
			)
			try {
				mocks.fetch.mockImplementation(
					async () => new Response(null, { status: 425 }),
				)
				await act(async () => button(copy.roles.team_workflows).click())
				expect(container.textContent).toContain(copy.saving)
				if (event === 'visibilitychange') visibility.mockReturnValue('hidden')
				;(event === 'pagehide' ? window : document).dispatchEvent(
					new Event(event),
				)
				await act(async () => vi.advanceTimersByTimeAsync(20_000))
				expect(requests('answered')).toHaveLength(1)
				expect(container.textContent).not.toContain(copy.saveFailed)
			} finally {
				visibility.mockRestore()
				vi.useRealTimers()
			}
		},
	)

	it('saves answers when AbortSignal.timeout is not available', async () => {
		const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout')
		Object.defineProperty(AbortSignal, 'timeout', {
			configurable: true,
			value: undefined,
		})
		try {
			mocks.post.mockResolvedValue({
				data: subscriber,
				headers: { [SIGNUP_SURVEY_HEADER]: 'token' },
			})
			await act(async () =>
				root.render(<SubscribeToConvertkitForm inlineSurvey />),
			)
			await submit()
			await act(async () => button(copy.roles.team_workflows).click())
			expect(container.textContent).toContain(copy.questions[2])
			expect(mocks.fetch.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)
		} finally {
			if (descriptor) Object.defineProperty(AbortSignal, 'timeout', descriptor)
			else Reflect.deleteProperty(AbortSignal, 'timeout')
		}
	})

	it('keeps confirmation visible while a write is pending, after failure, and after skipping the whole survey', async () => {
		mocks.post.mockResolvedValue({
			data: subscriber,
			headers: { [SIGNUP_SURVEY_HEADER]: 'offered-token' },
		})
		await act(async () =>
			root.render(<SubscribeToConvertkitForm inlineSurvey />),
		)
		await submit()
		await act(async () => button(copy.other).click())
		const field = container.querySelector('textarea')
		if (!field) throw new Error('No other field')
		await input(field, 'Something synthetic')
		const failedSave = Promise.withResolvers<Response>()
		mocks.fetch.mockReturnValueOnce(failedSave.promise)
		await act(async () => button(copy.next).click())
		expect(container.textContent).toContain(NEWSLETTER_CONFIRMATION_COPY)
		await act(async () =>
			failedSave.resolve(new Response(null, { status: 500 })),
		)
		expect(container.querySelector('[role=alert]')?.textContent).toBe(
			copy.saveFailed,
		)
		expect(container.textContent).toContain(NEWSLETTER_CONFIRMATION_COPY)
		await act(async () => button(copy.skipAll).click())
		expect(container.textContent).toContain(NEWSLETTER_CONFIRMATION_COPY)
		expect(container.textContent).not.toContain(copy.questions[2])
		expect(requests('dismissed')).toEqual([{ action: 'dismissed', step: 1 }])
	})
})
