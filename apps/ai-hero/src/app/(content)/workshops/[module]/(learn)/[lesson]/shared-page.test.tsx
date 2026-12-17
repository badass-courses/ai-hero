import { CRASH_COURSE_PREVIEW as preview } from '@/lib/crash-course-preview'
import { isValidElement, type ReactNode } from 'react'
import type { Lesson } from '@/lib/lessons'
import type { MinimalWorkshop } from '@/lib/workshops'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	compileMDX: vi.fn(),
	getAbilityForResource: vi.fn(),
	getCurrentAbilityRules: vi.fn(),
	abilitySeed: vi.fn(),
	getCachedLesson: vi.fn(),
	getExerciseSolution: vi.fn(),
	getCachedMinimalWorkshop: vi.fn(),
	getAiCodingDictionary: vi.fn(),
	redirect: vi.fn(),
	notFound: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
	debug: vi.fn(),
	getLessonVideoPlaybackResource: vi.fn(),
	getCachedLessonVideoTranscript: vi.fn(),
	getPlaybackPositionForResource: vi.fn(),
	getSignedLessonPlayback: vi.fn(),
	source: vi.fn(),
	controls: vi.fn(),
	commerce: vi.fn(),
}))

vi.mock('next/navigation', () => ({
	redirect: mocks.redirect,
	notFound: mocks.notFound,
}))

vi.mock('@/utils/compile-mdx', () => ({
	compileMDX: mocks.compileMDX,
}))

vi.mock('@/utils/get-current-ability-rules', () => ({
	getAbilityForResource: mocks.getAbilityForResource,
	getCurrentAbilityRules: mocks.getCurrentAbilityRules,
}))
vi.mock('@/lib/lesson-read-query', () => ({
	getCachedLesson: mocks.getCachedLesson,
	getExerciseSolution: mocks.getExerciseSolution,
}))
vi.mock('@/lib/workshops-query', () => ({
	getCachedMinimalWorkshop: mocks.getCachedMinimalWorkshop,
}))
vi.mock('@/app/(content)/workshops/_components/lesson-ability-seed', () => ({
	LessonAbilitySeed: mocks.abilitySeed,
}))

vi.mock('@/lib/ai-coding-dictionary', () => ({
	getAiCodingDictionary: mocks.getAiCodingDictionary,
}))

vi.mock('@/lib/lesson-video-query', () => ({
	getLessonVideoPlaybackResource: mocks.getLessonVideoPlaybackResource,
}))

vi.mock('@/lib/lesson-transcript-cache', () => ({
	getCachedLessonVideoTranscript: mocks.getCachedLessonVideoTranscript,
}))

vi.mock('@/lib/session-extract-query', () => ({
	getLessonSessionExtract: vi.fn().mockResolvedValue(null),
}))

vi.mock('@/lib/session-skill-links', () => ({
	getSessionSkillLinks: vi.fn().mockResolvedValue({}),
}))

vi.mock('@/lib/signed-lesson-playback', () => ({
	getSignedLessonPlayback: mocks.getSignedLessonPlayback,
}))

vi.mock('@/lib/progress', () => ({
	getPlaybackPositionForResource: mocks.getPlaybackPositionForResource,
}))
vi.mock('@/env.mjs', () => ({
	env: { NEXT_PUBLIC_URL: 'https://example.test' },
}))

vi.mock('@/server/logger', () => ({
	log: { info: mocks.info, warn: mocks.warn, debug: mocks.debug },
}))

vi.mock('@/server/auth', () => ({
	getServerAuthSession: vi.fn(),
}))

vi.mock('@coursebuilder/ui', () => ({ Skeleton: () => null }))
vi.mock('@coursebuilder/utils/cn', () => ({
	cn: (...values: unknown[]) => values.filter(Boolean).join(' '),
}))
vi.mock('@/app/(content)/_components/lesson-player-host', () => ({
	LessonVideoSource: mocks.source,
}))
vi.mock('@/app/(content)/_components/lesson-controls', () => ({
	LessonControls: mocks.controls,
}))
vi.mock('@/app/(content)/_components/video-transcript-renderer', () => ({
	Transcript: () => null,
}))
vi.mock('@/app/(content)/posts/_components/post-toc', () => ({
	default: () => null,
}))
vi.mock('@/app/(content)/workshops/_components/up-next', () => ({
	default: () => null,
}))
vi.mock(
	'@/app/(content)/workshops/_components/workshop-pricing-server',
	() => ({
		WorkshopPricing: ({
			children,
		}: {
			children: (props: object) => ReactNode
		}) => {
			mocks.commerce()
			return children({})
		},
	}),
)
vi.mock('@/components/content-read-tracker', () => ({
	ContentReadTracker: () => null,
}))
vi.mock('@/hooks/use-active-heading', () => ({
	ActiveHeadingProvider: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('../../../_components/lesson-body', () => ({
	LessonBody: () => null,
}))

import LessonPageWrapper, { dynamic } from './page'
import { LessonPage, type LessonTimingPart } from './shared-page'
import { sampleTimings } from '@/server/perf'
import { createAppAbility, defineRulesForPurchases } from '@/ability'
import { cohortAbilityFixture } from '@/ability/test-fixtures/cohort-content-scope'
import { subject } from '@casl/ability'
import { getServerAuthSession } from '@/server/auth'

const lesson = {
	id: 'lesson-1',
	type: 'lesson',
	fields: {
		slug: 'lesson-1',
		title: 'Office Hours',
		body: '<OfficeHoursSchedule cohortId="cohort-1" />',
	},
	resources: [],
} as unknown as Lesson

const workshop = {
	id: 'workshop-1',
	type: 'workshop',
	fields: { slug: 'workshop-1', title: 'Workshop' },
} as unknown as MinimalWorkshop

const baseAbility = {
	canViewLesson: true,
	canViewWorkshop: false,
	canInviteTeam: false,
	isRegionRestricted: false,
	isPendingOpenAccess: false,
	canCreate: false,
}

// Evaluate this server page's async component tree with its client boundaries
// mocked above. Unlike calling LessonPage alone, this executes the video registration
// and any pricing wrapper within Suspense (not its fallback).
async function resolveServerTree(node: ReactNode): Promise<void> {
	if (Array.isArray(node)) {
		for (const child of node) await resolveServerTree(child)
		return
	}
	if (!isValidElement<{ children?: ReactNode }>(node)) return
	if (typeof node.type === 'function') {
		const Component = node.type as (
			props: unknown,
		) => ReactNode | Promise<ReactNode>
		await resolveServerTree(await Component(node.props))
	} else {
		await resolveServerTree(node.props.children)
	}
}

function renderLessonPage(timings?: Parameters<typeof LessonPage>[0]['timings']) {
	return LessonPage({
		timings,
		lesson,
		workshop,
		params: { module: 'workshop-1', lesson: 'lesson-1' },
		searchParams: {},
	})
}

describe('LessonPage office-hours authorization context', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.getExerciseSolution.mockReset().mockResolvedValue(null)
		mocks.redirect.mockImplementation(() => {
			throw new Error('NEXT_REDIRECT')
		})
		mocks.notFound.mockImplementation(() => {
			throw new Error('NEXT_NOT_FOUND')
		})
		mocks.getAiCodingDictionary.mockResolvedValue({ entries: [] })
		mocks.compileMDX.mockResolvedValue({ content: null })
		mocks.getLessonVideoPlaybackResource.mockResolvedValue({
			id: 'video-1',
			muxPlaybackId: 'playback-1',
			chapters: [],
		})
		mocks.getCachedLessonVideoTranscript.mockResolvedValue(null)
		mocks.getPlaybackPositionForResource.mockResolvedValue(42)
		mocks.getSignedLessonPlayback.mockResolvedValue({ muxPlaybackId: 'playback-1' })
		mocks.source.mockReturnValue(null)
		mocks.controls.mockReturnValue(null)
	})

	it.each([
		['problem', false, false],
		['solution', false, true],
		['solution', true, false],
	] as const)(
		'plays the preview %s with owner=%s and the right exit',
		async (step, owner, exit) => {
			mocks.getAbilityForResource.mockResolvedValue({
				...baseAbility,
				canViewWorkshop: owner,
				lessonId: preview.lessonId,
			})
			const exercise = { ...lesson, id: preview.lessonId }
			const solution = { ...lesson, type: 'solution', id: preview.solutionId }
			mocks.getExerciseSolution.mockResolvedValue({
				lesson: exercise,
				solution,
			})
			await resolveServerTree(
				await LessonPage({
					workshop: { ...workshop, id: preview.workshopId },
					...(step === 'solution'
						? { lessonType: 'solution' }
						: { lesson: exercise }),
					params: {
						module: 'ai-coding-crash-course',
						lesson: 'the-grill-execute-clear-loop-fac85414',
					},
					searchParams: {},
				}),
			)
			expect(mocks.controls.mock.calls[0]![0].previewCourseHref).toBe(
				owner ? undefined : preview.courseHref,
			)
			expect(mocks.source.mock.calls[0]![0].video.previewCourseHref).toBe(
				exit ? preview.courseHref : undefined,
			)
			expect(mocks.getLessonVideoPlaybackResource).toHaveBeenCalledWith(
				step === 'solution' ? preview.solutionId : preview.lessonId,
			)
		},
	)

	it('does not substitute another solution for the approved walkthrough', async () => {
		mocks.getAbilityForResource.mockResolvedValue({
			...baseAbility,
			lessonId: preview.lessonId,
		})
		mocks.getExerciseSolution.mockResolvedValue({
			lesson: { ...lesson, id: preview.lessonId },
			solution: { ...lesson, type: 'solution', id: 'other' },
		})
		await expect(
			LessonPage({
				workshop: { ...workshop, id: preview.workshopId },
				lessonType: 'solution',
				params: {
					module: 'ai-coding-crash-course',
					lesson: 'the-grill-execute-clear-loop-fac85414',
				},
				searchParams: {},
			}),
		).rejects.toThrow('NEXT_NOT_FOUND')
		expect(mocks.getLessonVideoPlaybackResource).not.toHaveBeenCalled()
	})

	it('loads the solution for the lesson ID resolved by the access check, not the shared slug', async () => {
		const checkedLesson = { ...lesson, id: 'authorized-lesson' }
		mocks.getAbilityForResource.mockResolvedValue({
			...baseAbility,
			lessonId: checkedLesson.id,
		})
		mocks.getExerciseSolution.mockResolvedValue({
			lesson: checkedLesson,
			solution: { ...lesson, id: 'authorized-solution', type: 'solution' },
		})

		await resolveServerTree(
			await LessonPage({
				lessonType: 'solution',
				workshop,
				params: { module: 'workshop-1', lesson: 'shared-slug' },
				searchParams: {},
			}),
		)

		expect(mocks.getExerciseSolution).toHaveBeenCalledWith(
			checkedLesson.id,
			undefined,
		)
		expect(mocks.getLessonVideoPlaybackResource).toHaveBeenCalledWith(
			'authorized-solution',
		)
	})

	it.each([false, true])(
		'does not render a missing solution (parent access: %s)',
		async (canViewLesson) => {
			mocks.getAbilityForResource.mockResolvedValue({
				...baseAbility,
				canViewLesson,
				lessonId: lesson.id,
			})
			await expect(
				LessonPage({
					lessonType: 'solution',
					workshop,
					params: { module: 'workshop-1', lesson: 'lesson-1' },
					searchParams: {},
				}),
			).rejects.toThrow(canViewLesson ? 'NEXT_NOT_FOUND' : 'NEXT_REDIRECT')
			if (!canViewLesson)
				expect(mocks.getExerciseSolution).not.toHaveBeenCalled()
			expect(mocks.compileMDX).not.toHaveBeenCalled()
		},
	)

	it('keeps personalized rule seeding on a force-dynamic page', () => {
		expect(dynamic).toBe('force-dynamic')
	})

	it.each(['allowed', 'anonymous', 'denied'] as const)(
		'only seeds signed-in viewers after the lesson access check (%s)',
		async (viewer) => {
			const input = { moduleId: 'workshop-slug', lessonId: 'lesson-slug' }
			const rules = [{ action: 'manage', subject: 'all' }]
			mocks.getCachedLesson.mockResolvedValue(lesson)
			mocks.getCachedMinimalWorkshop.mockResolvedValue(workshop)
			mocks.abilitySeed.mockReturnValue(null)
			mocks.getCurrentAbilityRules.mockResolvedValue(rules)
			mocks.getAbilityForResource.mockResolvedValue({
				...baseAbility,
				canViewLesson: viewer !== 'denied',
			})
			vi.mocked(getServerAuthSession).mockResolvedValue({
				session:
					viewer === 'anonymous'
						? null
						: {
								expires: '2099-01-01T00:00:00.000Z',
								user: {
									id: 'viewer',
									email: 'viewer@example.test',
									role: 'user',
									memberships: null,
									roles: [],
									organizationRoles: [],
								},
							},
				ability: createAppAbility(),
			})

			const tree = await LessonPageWrapper({
				params: Promise.resolve({ module: input.moduleId, lesson: input.lessonId }),
				searchParams: Promise.resolve({}),
			})
			if (viewer === 'denied') {
				await expect(resolveServerTree(tree)).rejects.toThrow('NEXT_REDIRECT')
				expect(mocks.abilitySeed).not.toHaveBeenCalled()
			} else {
				await resolveServerTree(tree)
				expect(mocks.abilitySeed).toHaveBeenCalledWith({
					...input,
					viewer: viewer === 'allowed' ? { id: 'viewer', rules } : null,
				})
			}
			if (viewer === 'allowed') {
				expect(mocks.getCurrentAbilityRules.mock.calls).toEqual([[input]])
			} else {
				expect(mocks.getCurrentAbilityRules).not.toHaveBeenCalled()
			}
		},
	)

	it.each([true, false])('logs one sample for canViewLesson=%s', async (canViewLesson) => {
		vi.mocked(getServerAuthSession).mockResolvedValueOnce({
			session: null,
			ability: createAppAbility(),
		})
		mocks.getAbilityForResource.mockResolvedValue({ ...baseAbility, canViewLesson })
		const timings = sampleTimings<LessonTimingPart>('perf.lesson.timings', 1)
		await timings.measure('wrapperTotal', async () => null)

		const elapsed = expect.any(Number)
		let renderParts = {}
		if (canViewLesson) {
			await resolveServerTree(await renderLessonPage(timings))
			expect(mocks.getCachedLessonVideoTranscript).toHaveBeenCalledWith(lesson.id)
			renderParts = {
				dictionary: elapsed,
				compileMdx: elapsed,
				videoRegistration: elapsed,
				videoPlaybackResource: elapsed,
				videoSavedPosition: elapsed,
				videoSessionExtract: elapsed,
				videoPlaybackSetup: elapsed,
				transcript: elapsed,
			}
		} else {
			await expect(renderLessonPage(timings)).rejects.toThrow('NEXT_REDIRECT')
			expect(mocks.compileMDX).not.toHaveBeenCalled()
			expect(mocks.getLessonVideoPlaybackResource).not.toHaveBeenCalled()
		}

		expect(mocks.getAbilityForResource).toHaveBeenCalledWith(
			'lesson-1',
			'workshop-1',
			timings,
		)
		expect(mocks.info).toHaveBeenCalledOnce()
		expect(mocks.info).toHaveBeenCalledWith('perf.lesson.timings', {
			lessonType: 'lesson',
			signedIn: false,
			canViewLesson,
			wrapperTotal: elapsed,
			ability: elapsed,
			session: elapsed,
			...renderParts,
		})
	})

	it.each([
		['paid', { canViewWorkshop: true }],
		['free', { canViewWorkshop: false }],
		['team seat', { canViewWorkshop: true, canInviteTeam: true }],
		['regional entitlement abroad', { canViewWorkshop: true, isRegionRestricted: true }],
	])(
		'renders %s playback and completion boundaries without commerce',
		async (_, flags) => {
			mocks.getAbilityForResource.mockResolvedValue({
				...baseAbility,
				...flags,
			})
			await resolveServerTree(await renderLessonPage())

			expect(mocks.redirect).not.toHaveBeenCalled()
			expect(mocks.commerce).not.toHaveBeenCalled()
			expect(mocks.getLessonVideoPlaybackResource).toHaveBeenCalledWith(
				lesson.id,
			)
			expect(mocks.source).toHaveBeenCalledOnce()
			expect(mocks.controls).toHaveBeenCalledOnce()
			// Plain values only: the host in the layout must never suspend.
			expect(mocks.source.mock.calls[0]![0].video).toEqual({
				resource: lesson,
				muxPlaybackId: 'playback-1',
				chapters: [],
				savedPosition: 42,
				moduleSlug: 'workshop-1',
				sessionExtract: null,
				sessionSkillLinks: {},
				thumbnailUrl: null,
			})
		},
	)

	it.each([
		['denied', {}, true, 'no-purchase'],
		['revoked', { canViewWorkshop: false }, true, 'no-purchase'],
		['region restricted', { isRegionRestricted: true }, true, 'region-restricted'],
		['a team pool for another product', { canInviteTeam: true }, true, 'no-purchase'],
		['signed out', {}, false, 'signed-out'],
	])('redirects %s before protected work or commerce', async (_, flags, signedIn, reason) => {
		vi.mocked(getServerAuthSession).mockResolvedValue(
			(signedIn ? { session: { user: { id: 'viewer-1' } } } : { session: null }) as any,
		)
		mocks.getAbilityForResource.mockResolvedValue({
			...baseAbility,
			...flags,
			canViewLesson: false,
		})
		await expect(renderLessonPage()).rejects.toThrow('NEXT_REDIRECT')
		expect(mocks.redirect).toHaveBeenCalledWith(
			`/workshops/workshop-1?denied=${reason}`,
		)
		expect(mocks.getAiCodingDictionary).not.toHaveBeenCalled()
		expect(mocks.compileMDX).not.toHaveBeenCalled()
		expect(mocks.getLessonVideoPlaybackResource).not.toHaveBeenCalled()
		expect(mocks.getCachedLessonVideoTranscript).not.toHaveBeenCalled()
		expect(mocks.getPlaybackPositionForResource).not.toHaveBeenCalled()
		expect(mocks.getSignedLessonPlayback).not.toHaveBeenCalled()
		expect(mocks.commerce).not.toHaveBeenCalled()
		expect(mocks.source).not.toHaveBeenCalled()
	})

	it.each([
		['undated direct module', { contentIds: ['unrelated-workshop'] }],
		['started direct module', { contentIds: ['unrelated-workshop'], startsAt: '2000-01-01T00:00:00.000Z' }],
		['future direct module', { contentIds: ['unrelated-workshop'], startsAt: '2999-01-01T00:00:00.000Z' }],
		['section-shaped module', { contentIds: ['unrelated-workshop'], layout: 'section' }],
	] as const)('redirects an unrelated cohort holder in %s using actual rules', async (_, options) => {
		vi.mocked(getServerAuthSession).mockResolvedValue({
			session: { user: { id: 'cohort-holder' } },
		} as any)
		const fixture = cohortAbilityFixture({ ...options, contentIds: [...options.contentIds] })
		const ability = createAppAbility(defineRulesForPurchases(fixture.input))
		mocks.getAbilityForResource.mockResolvedValue({
			...baseAbility,
			canViewLesson: ability.can('read', subject('Content', { id: fixture.lesson.id })),
			canViewWorkshop: ability.can('read', subject('Content', { id: fixture.module.id })),
			isPendingOpenAccess: ability.can('read', 'PendingOpenAccess'),
		})
		await expect(LessonPage({ lesson: fixture.lesson, workshop: fixture.module,
			params: { module: fixture.module.id, lesson: fixture.lesson.id }, searchParams: {} })).rejects.toThrow('NEXT_REDIRECT')
		expect(mocks.redirect).toHaveBeenCalledWith(
			'/workshops/requested-workshop?denied=no-purchase',
		)
		expect(mocks.getAiCodingDictionary).not.toHaveBeenCalled()
		expect(mocks.compileMDX).not.toHaveBeenCalled()
		expect(mocks.getLessonVideoPlaybackResource).not.toHaveBeenCalled()
		expect(mocks.source).not.toHaveBeenCalled()
	})

	it('renders a legitimately scoped cohort lesson using actual rules', async () => {
		const fixture = cohortAbilityFixture({ contentIds: ['requested-workshop'], startsAt: '2000-01-01T00:00:00.000Z' })
		const ability = createAppAbility(defineRulesForPurchases(fixture.input))
		mocks.getAbilityForResource.mockResolvedValue({
			...baseAbility,
			canViewLesson: ability.can('read', subject('Content', { id: fixture.lesson.id })),
			canViewWorkshop: ability.can('read', subject('Content', { id: fixture.module.id })),
		})
		await resolveServerTree(await LessonPage({ lesson: fixture.lesson, workshop: fixture.module,
			params: { module: fixture.module.id, lesson: fixture.lesson.id }, searchParams: {} }))
		expect(mocks.redirect).not.toHaveBeenCalled()
		expect(mocks.compileMDX).toHaveBeenCalledOnce()
		expect(mocks.getLessonVideoPlaybackResource).toHaveBeenCalledWith(fixture.lesson.id)
		expect(mocks.source).toHaveBeenCalledOnce()
	})

	it('waits for authorization before starting protected work', async () => {
		let deny!: (ability: typeof baseAbility) => void
		mocks.getAbilityForResource.mockReturnValue(
			new Promise<typeof baseAbility>((resolve) => {
				deny = resolve
			}),
		)
		const page = renderLessonPage()
		await Promise.resolve()
		expect(mocks.getAiCodingDictionary).not.toHaveBeenCalled()
		expect(mocks.compileMDX).not.toHaveBeenCalled()
		expect(mocks.getLessonVideoPlaybackResource).not.toHaveBeenCalled()
		expect(mocks.commerce).not.toHaveBeenCalled()
		deny({ ...baseAbility, canViewLesson: false })
		await expect(page).rejects.toThrow('NEXT_REDIRECT')
	})

	it('fails closed when authorization fails', async () => {
		mocks.getAbilityForResource.mockRejectedValue(
			new Error('ability unavailable'),
		)
		await expect(renderLessonPage()).rejects.toThrow('ability unavailable')
		expect(mocks.getAiCodingDictionary).not.toHaveBeenCalled()
		expect(mocks.getLessonVideoPlaybackResource).not.toHaveBeenCalled()
		expect(mocks.commerce).not.toHaveBeenCalled()
	})

	it('passes signed playback and tokens to the persistent player host', async () => {
		mocks.getAbilityForResource.mockResolvedValue(baseAbility)
		const tokens = { playback: 'v-token', thumbnail: 't-token', storyboard: 's-token' }
		mocks.getSignedLessonPlayback.mockResolvedValue({ muxPlaybackId: 'signed-fixture', tokens })
		await resolveServerTree(await renderLessonPage())
		expect(mocks.source.mock.calls[0]![0].video).toMatchObject({ muxPlaybackId: 'signed-fixture', tokens })
		expect(mocks.getSignedLessonPlayback).toHaveBeenCalledWith(expect.objectContaining({ lessonId: lesson.id, workshopId: workshop.id }))
	})

	it('renders a v5 text lesson without a player or signing playback', async () => {
		mocks.getAbilityForResource.mockResolvedValue(baseAbility)
		mocks.getLessonVideoPlaybackResource.mockResolvedValue(null)
		const textLesson = { ...lesson, fields: { ...lesson.fields,
			body: '## FAQ\nAnswer', description: 'Questions', optional: true,
			courseSync: { lessonType: 'text', optionalOwnedBySync: true, videos: [] },
		} } as unknown as Lesson
		await resolveServerTree(await LessonPage({ lesson: textLesson, workshop,
			params: { module: 'workshop-1', lesson: 'lesson-1' }, searchParams: {} }))
		expect(mocks.source.mock.calls[0]![0].video).toBeNull()
		expect(mocks.getSignedLessonPlayback).not.toHaveBeenCalled()
		expect(mocks.compileMDX.mock.calls[0]?.[0]).toContain('## FAQ')
		expect(mocks.controls).toHaveBeenCalledOnce()
	})

	it('registers no video and loads no commerce when an authorized lesson has no playback', async () => {
		mocks.getAbilityForResource.mockResolvedValue(baseAbility)
		mocks.getLessonVideoPlaybackResource.mockResolvedValue(null)
		await resolveServerTree(await renderLessonPage())
		expect(mocks.commerce).not.toHaveBeenCalled()
		expect(mocks.source).toHaveBeenCalledOnce()
		expect(mocks.source.mock.calls[0]![0].video).toBeNull()
		expect(mocks.controls).toHaveBeenCalledOnce()
	})

	it('redirects a non-purchaser before MDX compilation', async () => {
		mocks.getAbilityForResource.mockResolvedValue({
			...baseAbility,
			canViewLesson: false,
		})

		await expect(renderLessonPage()).rejects.toThrow('NEXT_REDIRECT')

		expect(mocks.getAiCodingDictionary).not.toHaveBeenCalled()
		expect(mocks.compileMDX).not.toHaveBeenCalled()
	})

	it('does not put protected workshop context into an anonymous free lesson', async () => {
		mocks.getAbilityForResource.mockResolvedValue(baseAbility)

		await renderLessonPage()
		await vi.waitFor(() => expect(mocks.compileMDX).toHaveBeenCalledOnce())

		const context = mocks.compileMDX.mock.calls[0]?.[3]
		expect(context).not.toHaveProperty('officeHoursWorkshopId')
	})

	it('puts workshop context into a purchaser lesson for data-boundary recheck', async () => {
		mocks.getAbilityForResource.mockResolvedValue({
			...baseAbility,
			canViewWorkshop: true,
		})

		await renderLessonPage()
		await vi.waitFor(() => expect(mocks.compileMDX).toHaveBeenCalledOnce())

		expect(mocks.compileMDX.mock.calls[0]?.[3]).toMatchObject({
			lessonId: 'lesson-1',
			officeHoursWorkshopId: 'workshop-1',
		})
	})
})
