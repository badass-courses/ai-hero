import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
	const where = vi.fn()
	const remove = vi.fn(() => ({ where }))
	const update = vi.fn(() => ({ set: vi.fn(() => ({ where })) }))
	const insert = vi.fn(() => ({ values: vi.fn() }))
	return {
		findFirst: vi.fn(),
		findLinks: vi.fn(),
		manageAll: vi.fn(() => false),
		insert,
		remove,
		update,
		transaction: vi.fn(async (fn: (tx: { delete: typeof remove; update: typeof update }) => Promise<void>) => {
			await fn({ delete: remove, update })
		}),
	}
})

vi.mock('@/db', () => ({
	db: {
		query: {
			contentResource: { findFirst: mocks.findFirst },
			contentResourceResource: { findMany: mocks.findLinks, findFirst: vi.fn() },
		},
		delete: mocks.remove,
		insert: mocks.insert,
		update: mocks.update,
		transaction: mocks.transaction,
	},
}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: async () => ({
		session: { user: { id: 'editor' } },
		ability: {
			can: (_: string, target: string | { createdById: string }) =>
				target === 'Content' ||
				mocks.manageAll() ||
				(typeof target !== 'string' && target.createdById === 'editor'),
		},
	}),
}))
vi.mock('@/server/logger', () => ({ log: { info: vi.fn(), error: vi.fn() } }))

import {
	addQuestionToSurvey,
	createQuestion,
	deleteQuestion,
	deleteSurvey,
	removeQuestionFromSurvey,
	updateQuestion,
	updateQuestionPositions,
	updateSurvey,
} from './surveys-query'

const survey = { id: 'survey-fixture', type: 'survey', createdById: 'editor', deletedAt: null, fields: {} }
const question = { ...survey, id: 'question-fixture', type: 'question' }
const lesson = { ...survey, id: 'lesson-fixture', type: 'lesson' }
const foreign = { ...survey, id: 'foreign-survey', createdById: 'other' }

function expectNoWrites() {
	for (const write of [mocks.remove, mocks.insert, mocks.update, mocks.transaction]) {
		expect(write).not.toHaveBeenCalled()
	}
}

describe('survey authoring uses stored subjects', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.findFirst.mockReset()
		mocks.findLinks.mockReset().mockResolvedValue([])
		mocks.manageAll.mockReset().mockReturnValue(false)
	})

	it.each([lesson, foreign, { ...survey, deletedAt: new Date() }])(
		'denies deleting an ineligible survey (%j)',
		async (row) => {
			mocks.findFirst.mockResolvedValue(row)
			await expect(deleteSurvey(row.id)).rejects.toThrow('Unauthorized')
			expectNoWrites()
		},
	)

	it('deletes the authorized survey and its links', async () => {
		mocks.findFirst.mockResolvedValue(survey)
		await expect(deleteSurvey(survey.id)).resolves.toEqual({ success: true })
		expect(mocks.remove).toHaveBeenCalledTimes(2)
	})

	it('rejects a lesson as a question', async () => {
		mocks.findFirst.mockResolvedValue(lesson)
		await expect(deleteQuestion(lesson.id)).rejects.toThrow('Unauthorized')
		expectNoWrites()
	})

	it('rejects deleting a question without a persisted survey link', async () => {
		mocks.findFirst.mockResolvedValue(question)
		await expect(deleteQuestion(question.id)).rejects.toThrow('Unauthorized')
		expectNoWrites()
	})

	it('allows manage all to delete an active orphan question from another author', async () => {
		mocks.manageAll.mockReturnValue(true)
		mocks.findFirst.mockResolvedValue({ ...question, createdById: 'other' })

		await expect(deleteQuestion(question.id)).resolves.toEqual({ success: true })
		expect(mocks.remove).toHaveBeenCalledOnce()
	})

	it('checks the stored question type even for manage all', async () => {
		mocks.manageAll.mockReturnValue(true)
		mocks.findFirst.mockResolvedValue(lesson)
		await expect(deleteQuestion(lesson.id)).rejects.toThrow('Unauthorized')
		expectNoWrites()
	})

	it('rejects a shared question deletion when any survey is out of scope', async () => {
		mocks.findFirst.mockResolvedValueOnce(question).mockResolvedValueOnce(survey).mockResolvedValueOnce(foreign)
		mocks.findLinks.mockResolvedValue([{ resourceOfId: survey.id }, { resourceOfId: foreign.id }])
		await expect(deleteQuestion(question.id)).rejects.toThrow('Unauthorized')
		expectNoWrites()
	})

	it('deletes a question linked to a survey the editor may update', async () => {
		mocks.findFirst.mockResolvedValueOnce(question).mockResolvedValueOnce(survey)
		mocks.findLinks.mockResolvedValue([{ resourceOfId: survey.id }])
		await expect(deleteQuestion(question.id)).resolves.toEqual({ success: true })
		expect(mocks.remove).toHaveBeenCalledTimes(2)
	})

	it('checks the destination survey before creating a question', async () => {
		mocks.findFirst.mockResolvedValue(foreign)
		await expect(createQuestion({ surveyId: foreign.id, slug: 'fixture', question: 'Fixture?', type: 'essay' })).rejects.toThrow('Unauthorized')
		expectNoWrites()
	})

	it('checks the stored record before updating survey or question fields', async () => {
		mocks.findFirst.mockResolvedValueOnce(foreign).mockResolvedValueOnce(lesson)
		await expect(updateSurvey({ id: foreign.id, fields: {} })).rejects.toThrow('Unauthorized')
		await expect(updateQuestion({ id: lesson.id, fields: {} })).rejects.toThrow('Unauthorized')
		expectNoWrites()
	})

	it('allows updates to a stored survey and question', async () => {
		mocks.findFirst.mockResolvedValueOnce(survey).mockResolvedValueOnce(survey).mockResolvedValueOnce(question).mockResolvedValueOnce(question)
		await expect(updateSurvey({ id: survey.id, fields: {} })).resolves.toEqual(survey)
		await expect(updateQuestion({ id: question.id, fields: {} })).resolves.toEqual(question)
		expect(mocks.update).toHaveBeenCalledTimes(2)
	})

	it('allows attaching, moving and detaching an eligible question', async () => {
		mocks.findFirst.mockResolvedValueOnce(survey).mockResolvedValueOnce(question)
			.mockResolvedValueOnce(survey).mockResolvedValueOnce(question)
			.mockResolvedValueOnce(survey).mockResolvedValueOnce(question)
		const relation = { surveyId: survey.id, questionId: question.id }
		await addQuestionToSurvey(relation)
		await updateQuestionPositions({ surveyId: survey.id, questions: [{ questionId: question.id, position: 1 }] })
		await removeQuestionFromSurvey(relation)
		expect(mocks.insert).toHaveBeenCalledOnce()
		expect(mocks.update).toHaveBeenCalledOnce()
		expect(mocks.remove).toHaveBeenCalledOnce()
	})

	it('does not attach, detach or reorder a non-question', async () => {
		mocks.findFirst.mockResolvedValueOnce(survey).mockResolvedValueOnce(lesson)
			.mockResolvedValueOnce(survey).mockResolvedValueOnce(lesson)
			.mockResolvedValueOnce(survey).mockResolvedValueOnce(lesson)
		const relation = { surveyId: survey.id, questionId: lesson.id }
		await expect(addQuestionToSurvey(relation)).rejects.toThrow('Unauthorized')
		await expect(removeQuestionFromSurvey(relation)).rejects.toThrow('Unauthorized')
		await expect(updateQuestionPositions({ surveyId: survey.id, questions: [{ questionId: lesson.id, position: 0 }] })).rejects.toThrow('Unauthorized')
		expectNoWrites()
	})
})
