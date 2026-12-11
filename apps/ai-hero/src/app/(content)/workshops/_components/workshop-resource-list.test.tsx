import { CRASH_COURSE_PREVIEW as preview } from '@/lib/crash-course-preview'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type {
	CohortNavigation,
	CohortWorkshopNav,
} from '@/lib/cohort-navigation'
import { createAppAbility } from '@/ability'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ResourceListViewProps } from '../../_components/resource-list-view'

const mocks = vi.hoisted(() => ({
	cohortNavigation: null as CohortNavigation | null,
	captured: null as ResourceListViewProps | null,
	params: {} as Record<string, string>,
}))

vi.mock('next/navigation', () => ({
	useParams: () => ({ module: 'claude-code~p9j8f', ...mocks.params }),
	usePathname: () => '/workshops/claude-code~p9j8f/permissions~pwt8r',
}))

vi.mock('./use-workshop-ability', () => ({
	useWorkshopAbilityRules: () => ({
		query: { data: [], status: 'success' },
		sessionStatus: 'authenticated',
	}),
}))

vi.mock('./cohort-navigation-provider', () => ({
	useCohortNavigation: () => mocks.cohortNavigation,
}))

vi.mock(
	'@/app/(content)/workshops/_components/workshop-navigation-provider',
	() => ({
		useWorkshopNavigation: () => ({
			id: 'workshop-p9j8f',
			fields: {
				slug: 'claude-code~p9j8f',
				title: 'Getting To Know Claude Code',
			},
			resources: [],
			isSidebarCollapsed: false,
			setIsSidebarCollapsed: () => {},
		}),
	}),
)

vi.mock('@/app/(content)/_components/module-progress-provider', () => ({
	useModuleProgress: () => ({ moduleProgress: null }),
}))

// The rendering of these props is covered by `resource-list-view.test.tsx`;
// here we only care what this component decides to pass down.
vi.mock('../../_components/resource-list-view', () => ({
	ResourceListView: (props: ResourceListViewProps) => {
		mocks.captured = props
		return null
	},
}))

import {
	getAnonymousWorkshopAbilityRules,
	WorkshopResourceList,
} from './workshop-resource-list'

function workshop(
	overrides: Partial<CohortWorkshopNav> & { id: string },
): CohortWorkshopNav {
	return {
		slug: `${overrides.id}-slug`,
		title: `Workshop ${overrides.id}`,
		position: 0,
		state: 'published',
		startsAt: null,
		timezone: 'America/Los_Angeles',
		firstLesson: { slug: 'first-lesson', title: 'First Lesson' },
		...overrides,
	}
}

function cohortWithNext(
	nextOverrides: Partial<CohortWorkshopNav> = {},
): CohortNavigation {
	return {
		id: 'cohort-m0k0w',
		slug: 'ai-coding-for-real-engineers',
		title: 'AI Coding for Real Engineers',
		workshops: [
			workshop({ id: 'workshop-ubuuc' }),
			workshop({ id: 'workshop-p9j8f' }),
			workshop({
				id: 'workshop-bfkce',
				title: 'Day 1 Fundamentals',
				slug: 'fundamentals~bfkce',
				firstLesson: {
					slug: 'llm-constraints~z2y87',
					title: 'The Constraints Of LLMs',
				},
				...nextOverrides,
			}),
		],
	}
}

// Annotated because the reset narrows `captured` to `null` for the compiler —
// it cannot see that rendering assigns it.
function renderList(): ResourceListViewProps | null {
	mocks.captured = null
	renderToStaticMarkup(<WorkshopResourceList />)
	return mocks.captured
}

describe('WorkshopResourceList cohort context', () => {
	beforeEach(() => {
		mocks.cohortNavigation = cohortWithNext()
	})

	it('labels the workshop with its place in the cohort', () => {
		expect(renderList()?.positionLabel).toBe('Workshop 2 of 3')
	})

	it('points the next workshop at its first lesson', () => {
		expect(renderList()?.nextModule).toEqual({
			title: 'Day 1 Fundamentals',
			href: '/workshops/fundamentals~bfkce/llm-constraints~z2y87',
			locked: false,
			unlocksAt: null,
		})
	})

	it('locks an unreleased next workshop and points at its overview', () => {
		mocks.cohortNavigation = cohortWithNext({
			startsAt: '2099-06-01T07:01:00.000Z',
		})

		expect(renderList()?.nextModule).toMatchObject({
			href: '/workshops/fundamentals~bfkce',
			locked: true,
			unlocksAt: 'June 1, 2099',
		})
	})

	it('points at the overview when the next workshop has no lessons yet', () => {
		mocks.cohortNavigation = cohortWithNext({ firstLesson: null })

		expect(renderList()?.nextModule).toMatchObject({
			href: '/workshops/fundamentals~bfkce',
			locked: false,
		})
	})

	it('leaves both off for a workshop sold on its own', () => {
		mocks.cohortNavigation = null
		const props = renderList()

		expect(props?.positionLabel).toBeUndefined()
		expect(props?.nextModule).toBeUndefined()
	})

	it('leaves the next module off at the last workshop in the cohort', () => {
		mocks.cohortNavigation = {
			...cohortWithNext(),
			workshops: [workshop({ id: 'workshop-p9j8f' })],
		}

		expect(renderList()?.nextModule).toBeUndefined()
		expect(renderList()?.positionLabel).toBe('Workshop 1 of 1')
	})
})

describe('WorkshopResourceList current lesson', () => {
	beforeEach(() => {
		mocks.cohortNavigation = null
		mocks.params = {}
	})

	// The lesson layout stays mounted while the lesson changes, so the slug
	// has to come from the URL rather than from the layout.
	it('marks the lesson in the URL as current', () => {
		mocks.params = { lesson: 'permissions~pwt8r' }

		expect(renderList()?.currentSlug).toBe('permissions~pwt8r')
	})

	it('marks nothing current on the workshop page', () => {
		expect(renderList()?.currentSlug).toBeUndefined()
	})
})

describe('anonymous workshop ability', () => {
	it('links only resources marked free in the cached curriculum', () => {
		const freeLesson = { id: 'free-lesson', type: 'lesson', fields: {} }
		const paidLesson = { id: 'paid-lesson', type: 'lesson', fields: {} }
		const ability = createAppAbility(
			getAnonymousWorkshopAbilityRules({
				id: 'workshop',
				type: 'workshop',
				fields: {},
				resources: [
					{
						metadata: { tier: 'free' },
						resource: freeLesson,
					},
					{
						metadata: { tier: 'standard' },
						resource: paidLesson,
					},
				],
			} as any),
		)

		expect(
			ability.can('read', {
				...freeLesson,
				__caslSubjectType__: 'Content',
			} as any),
		).toBe(true)
		expect(
			ability.can('read', {
				...paidLesson,
				__caslSubjectType__: 'Content',
			} as any),
		).toBe(false)
	})

	it('links just the sample inside the paid Fundamentals section', () => {
		const rules = getAnonymousWorkshopAbilityRules({
			id: preview.workshopId,
			type: 'workshop',
			fields: {},
			resources: [
				{
					resource: {
						id: 'fundamentals',
						type: 'section',
						resources: ['before', preview.lessonId, 'after'].map((id) => ({
							resource: { id, type: 'lesson', fields: {} },
						})),
					},
				},
			],
		} as any)
		expect(rules[0]?.conditions).toEqual({ id: { $in: [preview.lessonId] } })
	})

	it('grants every lesson in a free section', () => {
		const rules = getAnonymousWorkshopAbilityRules({
			id: 'workshop',
			type: 'workshop',
			fields: {},
			resources: [
				{
					metadata: { tier: 'free' },
					resource: {
						id: 'section',
						type: 'section',
						fields: {},
						resources: [
							{ resource: { id: 'lesson', type: 'lesson', fields: {} } },
						],
					},
				},
			],
		} as any)

		expect(rules[0]?.conditions).toEqual({ id: { $in: ['lesson'] } })
	})
})
