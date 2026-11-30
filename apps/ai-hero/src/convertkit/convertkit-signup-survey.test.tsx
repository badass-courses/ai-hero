// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	SIGNUP_SURVEY_HEADER,
	SIGNUP_SURVEY_PATH,
} from '@/lib/signup-survey/contract'
import { NEWSLETTER_CONFIRMATION_COPY } from '@/components/cta/signup-confirmation-copy'
import { SIGNUP_SURVEY_COPY as copy } from '@/components/cta/signup-survey-copy'

const mocks = vi.hoisted(() => ({ post: vi.fn(), fetch: vi.fn() }))
vi.mock('axios', () => ({ default: { post: mocks.post } }))
vi.mock('@/hooks/use-subscribe-bot-protection', () => ({
	useSubscribeBotProtection: () => async () => undefined,
}))

import { SubscribeToConvertkitForm } from './convertkit-subscribe-form'

const subscriber = { id: 42, email_address: 'reader@example.test', fields: {} }
let root: Root
let container: HTMLDivElement

beforeEach(() => {
	vi.resetAllMocks()
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	vi.stubGlobal('fetch', mocks.fetch)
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
		expect(container.textContent).toContain(copy.questions[1])
		await act(async () => {
			const option = button(copy.roles.team_workflows)
			option.click()
			option.click()
		})
		expect(container.textContent).toContain(copy.questions[2])
		await act(async () => button(copy.skip).click())
		expect(container.textContent).toContain(copy.questions[3])
		const field = container.querySelector('textarea')
		if (!field) throw new Error('No free-text field')
		await input(field, 'A synthetic answer')
		await act(async () => button(copy.finish).click())
		expect(container.textContent).toContain(copy.thanks)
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
			failedSave.resolve(new Response(null, { status: 503 })),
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
