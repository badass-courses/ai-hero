import { afterEach, expect, it, vi } from 'vitest'

import { readSurveyLink } from './survey-link'

afterEach(() => {
	vi.unstubAllGlobals()
})

const storage = (getItem: (key: string) => string | null) =>
	vi.stubGlobal('window', { sessionStorage: { getItem } })

it('is the link that opened this survey, and no other', () => {
	const link = { subscriberId: '12', shKit: 'abc' }
	storage((key) =>
		key === 'reader-link:/survey/one' ? JSON.stringify(link) : null,
	)
	expect(readSurveyLink('/survey/one')).toEqual(link)
	expect(readSurveyLink('/survey/two')).toEqual({})
})

it('is empty on the server and without storage', () => {
	expect(readSurveyLink('/survey/one')).toEqual({})
	storage(() => {
		throw new Error('denied')
	})
	expect(readSurveyLink('/survey/one')).toEqual({})
})
