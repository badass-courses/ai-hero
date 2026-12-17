import { subject } from '@casl/ability'
import { describe, expect, it } from 'vitest'

import {
	createAppAbility,
	defineRulesForPurchases,
	getAbility,
	type User,
} from '@/ability'
import { getContentReadFilters } from '@/lib/content-read-policy'
import { buildTypesenseContentFilter } from '@/lib/typesense-content-filter'
import {
	buildPersonalAccessTokenAbility,
	canPublishContent,
} from '@/server/pat-scopes'

const user = (...roles: string[]): User => ({
	id: 'author',
	roles: roles.map((name) => ({ name })),
})
const ownRecord = {
	id: 'post_own',
	type: 'post',
	createdById: 'author',
	createdAt: null,
	updatedAt: null,
	deletedAt: null,
	resources: [],
	organizationId: null,
	createdByOrganizationMembershipId: null,
}
const otherRecord = { ...ownRecord, id: 'post_other', createdById: 'other' }
const own = subject('Content', { ...ownRecord })
const other = subject('Content', { ...otherRecord })
const workspaceActions = [
	'update',
	'delete',
	'publish',
	'read_privileged',
] as const

const builders = {
	request: (user: User) => getAbility({ user }),
	viewer: (user: User) => createAppAbility(defineRulesForPurchases({ user })),
}

describe.each(Object.entries(builders))('%s content ability', (_, build) => {
	it('requires a record for owner-scoped permissions', () => {
		const ability = build(user('contributor'))
		for (const action of workspaceActions) {
			expect(ability.can(action, 'Content'), action).toBe(false)
		}
		expect(ability.can('read_privileged', own)).toBe(false)
		expect(ability.can('create', 'Content')).toBe(true)
		for (const action of ['read', 'update', 'delete', 'publish'] as const) {
			expect(ability.can(action, own), action).toBe(true)
			expect(ability.can(action, other), action).toBe(false)
		}
		expect(getContentReadFilters(ability)).toEqual({
			states: ['published'],
			visibility: ['public', 'unlisted'],
		})
		expect(buildTypesenseContentFilter({ ability })).toBe(
			'state:=published && visibility:=public',
		)
	})

	it.each([['admin'], ['admin', 'contributor']])(
		'keeps workspace permissions for %j',
		(...roles) => {
			const ability = build(user(...roles))
			for (const action of workspaceActions) {
				expect(ability.can(action, 'Content'), action).toBe(true)
			}
			expect(canPublishContent(ability, otherRecord)).toBe(true)
			expect(buildTypesenseContentFilter({ ability })).toBeUndefined()
		},
	)

	it('keeps reviewers read-only', () => {
		const ability = build(user('reviewer'))
		expect(ability.can('read', other)).toBe(true)
		for (const action of workspaceActions) {
			expect(ability.can(action, 'Content'), action).toBe(false)
		}
		expect(canPublishContent(ability, ownRecord)).toBe(false)
	})
})

it('distinguishes record publication from a workspace publish scope', () => {
	const contributor = getAbility({ user: user('contributor') })
	expect(canPublishContent(contributor, ownRecord)).toBe(true)
	expect(canPublishContent(contributor, otherRecord)).toBe(false)
	expect(canPublishContent(contributor)).toBe(false)

	const token = buildPersonalAccessTokenAbility(['content:publish'])
	expect(canPublishContent(token)).toBe(true)
	expect(canPublishContent(token, otherRecord)).toBe(true)
})
