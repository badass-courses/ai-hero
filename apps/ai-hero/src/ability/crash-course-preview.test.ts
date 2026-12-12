import { createAppAbility, defineRulesForPurchases } from '@/ability'
import { CRASH_COURSE_PREVIEW as preview } from '@/lib/crash-course-preview'
import { subject } from '@casl/ability'
import { describe, expect, it } from 'vitest'
import { cohortAbilityFixture } from './test-fixtures/cohort-content-scope'

const child = (id: string, type = 'lesson') => ({
	resourceId: id,
	resource: { id, type },
})

function reader(
	viewer: 'visitor' | 'member' | 'owner',
	workshopId: string = preview.workshopId,
	placement = child(preview.lessonId),
) {
	const { input } = cohortAbilityFixture({
		contentIds: viewer === 'owner' ? [workshopId] : [],
		entitlementType: 'workshop-type',
	})
	const resources = [child('before'), placement, child('after')]
	const ability = createAppAbility(
		defineRulesForPurchases({
			...input,
			user: viewer === 'visitor' ? null : input.user,
			module: {
				id: workshopId,
				type: 'workshop',
				fields: {},
				resources: [
					{
						resourceId: 'fundamentals',
						resource: { id: 'fundamentals', type: 'section', resources },
					},
				],
			},
			allModuleResourceIds: resources.map((r) => r.resourceId),
		}),
	)
	return (id: string) => ability.can('read', subject('Content', { id }))
}

describe('Crash Course sample', () => {
	it.each(['visitor', 'member'] as const)(
		'grants only the placed lesson to a %s',
		(viewer) => {
			const canRead = reader(viewer)
			expect(canRead(preview.lessonId)).toBe(true)
			for (const id of [
				preview.workshopId,
				'fundamentals',
				'before',
				'after',
				preview.solutionId,
			]) {
				expect(canRead(id)).toBe(false)
			}
		},
	)
	it('requires the exact lesson in this workshop', () => {
		expect(reader('visitor', 'other')(preview.lessonId)).toBe(false)
		expect(reader('visitor', undefined, child('other'))(preview.lessonId)).toBe(
			false,
		)
		expect(
			reader(
				'visitor',
				undefined,
				child(preview.lessonId, 'post'),
			)(preview.lessonId),
		).toBe(false)
	})
	it('retains the other lessons for an owner', () => {
		const canRead = reader('owner')
		for (const id of [preview.workshopId, 'before', preview.lessonId, 'after'])
			expect(canRead(id)).toBe(true)
	})
})
