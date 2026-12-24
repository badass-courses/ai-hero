import { describe, expect, it } from 'vitest'

import { productEnrollmentPhase } from './enrollment-window'

const OPENS = '2026-11-01T17:00:00.000Z'
const CLOSES = '2026-11-10T17:00:00.000Z'
const phase = (
	type: string | null | undefined,
	fields: Record<string, string | null> | null,
	now: string,
) => productEnrollmentPhase({ type, fields }, new Date(now))

describe('productEnrollmentPhase', () => {
	it.each(['cohort', 'live', 'self-paced'])(
		'reads both dates of a %s, exclusive at each instant',
		(type) => {
			const dates = { openEnrollment: OPENS, closeEnrollment: CLOSES }
			expect(phase(type, dates, '2026-11-01T16:59:59.999Z')).toBe('before-open')
			expect(phase(type, dates, OPENS)).toBe('before-open')
			expect(phase(type, dates, '2026-11-01T17:00:00.001Z')).toBe('open')
			expect(phase(type, dates, '2026-11-10T16:59:59.999Z')).toBe('open')
			expect(phase(type, dates, CLOSES)).toBe('closed')
		},
	)

	it.each(['cohort', 'live', 'self-paced', 'membership', null, undefined])(
		'puts no restriction on a %s without dates',
		(type) => {
			expect(phase(type, null, CLOSES)).toBe('open')
			expect(phase(type, {}, CLOSES)).toBe('open')
			expect(
				phase(type, { openEnrollment: null, closeEnrollment: '' }, CLOSES),
			).toBe('open')
		},
	)

	it('ignores a broken date and still reads the other one', () => {
		const broken = { openEnrollment: 'soon', closeEnrollment: 'later' }
		expect(phase('cohort', broken, CLOSES)).toBe('open')
		expect(phase('self-paced', broken, CLOSES)).toBe('open')
		expect(
			phase('cohort', { ...broken, closeEnrollment: CLOSES }, CLOSES),
		).toBe('closed')
		expect(phase('cohort', { ...broken, openEnrollment: OPENS }, OPENS)).toBe(
			'before-open',
		)
	})

	it('gives a workshop no window until it has an open date, as its page does', () => {
		expect(phase('self-paced', { closeEnrollment: OPENS }, CLOSES)).toBe('open')
		expect(phase('live', { closeEnrollment: OPENS }, CLOSES)).toBe('closed')
	})

	it('leaves types without an enrollment window open', () => {
		expect(phase('membership', { closeEnrollment: OPENS }, CLOSES)).toBe('open')
	})
})
