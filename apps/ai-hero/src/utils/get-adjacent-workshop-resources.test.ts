import { describe, expect, it } from 'vitest'

import { getAdjacentWorkshopResources } from './get-adjacent-workshop-resources'

const base = {
	createdById: 'u',
	createdAt: new Date(),
	updatedAt: new Date(),
	deletedAt: null,
	organizationId: null,
	createdByOrganizationMembershipId: null,
}
const wrap = (resource: any, of: string) => ({
	resourceId: resource.id,
	resourceOfId: of,
	position: 0,
	metadata: {},
	createdAt: new Date(),
	updatedAt: new Date(),
	deletedAt: null,
	resource,
})
const solution = {
	...base,
	id: 'sol',
	type: 'solution',
	fields: { slug: 's' },
}
const video = { ...base, id: 'vid', type: 'videoResource', fields: {} }
const lesson = {
	...base,
	id: 'last',
	type: 'lesson',
	fields: { slug: 'last' },
	// Tied positions: the video can come before or after the solution.
	resources: [wrap(solution, 'last'), wrap(video, 'last')],
}
const navigation = {
	...base,
	id: 'w',
	type: 'workshop',
	fields: { slug: 'w' },
	resources: [wrap(lesson, 'w')],
} as never

describe('getAdjacentWorkshopResources', () => {
	it("puts a Problem's own Solution next, even as the final resource", () => {
		const adj = getAdjacentWorkshopResources(navigation, 'last')
		expect(adj.nextResource?.id).toBe('sol')
		expect(adj.isSolutionNext).toBe(true)
	})
	it('has nothing after the last Solution', () => {
		expect(
			getAdjacentWorkshopResources(navigation, 'sol').nextResource,
		).toBeNull()
	})
})
