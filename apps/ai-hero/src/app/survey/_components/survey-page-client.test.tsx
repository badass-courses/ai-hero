// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	verifiedLink: vi.fn(),
	answer: vi.fn(),
	answerAll: vi.fn(),
	renderer: vi.fn(),
}))

vi.mock('next/navigation', () => ({ usePathname: () => '/survey/one' }))
vi.mock('next-auth/react', () => ({
	useSession: () => ({ data: null, status: 'unauthenticated' }),
}))
vi.mock('@/hooks/use-convertkit-subscriber-url-param', () => ({
	useConvertkitSubscriberUrlParam: () => true,
}))
vi.mock('@/trpc/react', () => ({
	api: {
		ability: {
			getCurrentSubscriberFromCookie: {
				useQuery: () => ({ data: undefined, status: 'success' }),
			},
			getVerifiedLinkSubscriber: { useQuery: mocks.verifiedLink },
		},
		convertkit: {
			answerSurvey: { useMutation: () => ({ mutate: mocks.answer }) },
			answerSurveyMultiple: {
				useMutation: () => ({ mutate: mocks.answerAll }),
			},
		},
	},
}))
vi.mock('@coursebuilder/survey', () => ({
	useSurveyPageOfferMachine: () => ({
		currentQuestion: {},
		currentQuestionId: 'q1',
		isLoading: false,
		isComplete: false,
		isPresenting: true,
		sendToMachine: vi.fn(),
		handleSubmitAnswer: vi.fn(),
		machineState: { matches: () => false, context: { answers: { q1: 'a' } } },
	}),
}))
vi.mock('./ai-coding-readiness-result', () => ({
	AiCodingReadinessResult: () => null,
	isAiCodingReadinessSurvey: () => false,
}))
vi.mock('./value-path-completion-result', () => ({
	ValuePathCompletionResult: () => null,
	isSkillsWorkflowCompletionSurvey: () => false,
}))
vi.mock('./survey-renderer', () => ({
	SurveyRenderer: (props: unknown) => {
		mocks.renderer(props)
		return null
	},
}))

import { SurveyPageClient } from './survey-page-client'

async function openSurvey() {
	await act(async () =>
		createRoot(document.createElement('div')).render(
			<SurveyPageClient
				quizResource={{} as never}
				surveyConfig={{} as never}
				surveyId="one"
			/>,
		),
	)
	return mocks.renderer.mock.lastCall![0]
}

beforeEach(() => {
	vi.clearAllMocks()
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	sessionStorage.clear()
	mocks.verifiedLink.mockImplementation((_input, { enabled }) => ({
		data: enabled ? { id: 12, email_address: 'reader@example.test' } : null,
		isLoading: false,
	}))
})

it('checks the link that opened it and answers with it', async () => {
	const link = { subscriberId: '12', shKit: 'abc' }
	sessionStorage.setItem('reader-link:/survey/one', JSON.stringify(link))
	const { handleSubmitAnswer, onEmailSubmit } = await openSurvey()

	expect(mocks.verifiedLink).toHaveBeenLastCalledWith(link, { enabled: true })
	await act(async () =>
		handleSubmitAnswer({ answer: 'a', currentQuestionId: 'q1' }),
	)
	expect(mocks.answer).toHaveBeenCalledWith({
		answer: 'a',
		question: 'q1',
		surveyId: 'one',
		link,
	})
	await act(async () => onEmailSubmit('reader@example.test'))
	expect(mocks.answerAll).toHaveBeenCalledWith({
		answers: { q1: 'a' },
		surveyId: 'one',
		link,
	})
})

it('checks nothing without one', async () => {
	await openSurvey()

	expect(mocks.verifiedLink).toHaveBeenLastCalledWith(
		{ shKit: '', subscriberId: undefined },
		{ enabled: false },
	)
})
