import Link from 'next/link'
import {
	CRASH_COURSE_PREVIEW,
	isCrashCoursePreview,
} from '@/lib/crash-course-preview'
import { TYPE } from '@/components/landing/type'
import { Suspense, type ReactNode } from 'react'
import { notFound, redirect } from 'next/navigation'
import { LessonControls } from '@/app/(content)/_components/lesson-controls'
import { LessonVideoSource } from '@/app/(content)/_components/lesson-player-host'
import { Transcript } from '@/app/(content)/_components/video-transcript-renderer'
import PostToC from '@/app/(content)/posts/_components/post-toc'
import UpNext from '@/app/(content)/workshops/_components/up-next'
import { ContentReadTracker } from '@/components/content-read-tracker'
import { env } from '@/env.mjs'
import { ActiveHeadingProvider } from '@/hooks/use-active-heading'
import { getAiCodingDictionary } from '@/lib/ai-coding-dictionary'
import { getExerciseSolution } from '@/lib/lesson-read-query'
import { getCachedLessonVideoTranscript } from '@/lib/lesson-transcript-cache'
import { getLessonVideoPlaybackResource } from '@/lib/lesson-video-query'
import type { Lesson } from '@/lib/lessons'
import { getLessonSessionExtract } from '@/lib/session-extract-query'
import { getSessionSkillLinks } from '@/lib/session-skill-links'
import { MinimalWorkshop } from '@/lib/workshops'
import { getSignedLessonPlayback } from '@/lib/signed-lesson-playback'
import { getPlaybackPositionForResource } from '@/lib/progress'
import { deniedRedirectPath, lessonDenialReason } from '@/lib/lesson-denial'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'
import { noTimings, type Timings } from '@/server/perf'
import { compileMDX } from '@/utils/compile-mdx'
import {
	getAbilityForResource,
	type AbilityTimingPart,
	type AbilityForResource,
} from '@/utils/get-current-ability-rules'

import { Skeleton } from '@coursebuilder/ui'
import { cn } from '@coursebuilder/utils/cn'

import { LessonBody } from '../../../_components/lesson-body'
import { WORKSHOP_CTA_BUTTON } from '../../../_components/workshop-cta-button'

const accessTimingParts = ['wrapperTotal', 'ability', 'session'] as const
const renderTimingParts = [
	...accessTimingParts,
	'dictionary',
	'compileMdx',
	'videoRegistration',
	'videoPlaybackSetup',
	'transcript',
] as const

export type LessonTimingPart =
	| (typeof renderTimingParts)[number]
	| 'videoPlaybackResource'
	| 'videoSavedPosition'
	| 'videoSessionExtract'
	| AbilityTimingPart

type LessonTimings = Timings<LessonTimingPart>

export async function LessonPage({
	lesson: requestedLesson,
	params,
	lessonType = 'lesson',
	workshop,
	abilitySeed,
	timings = noTimings,
}: {
	params: { module: string; lesson: string }
	exerciseLoader?: Promise<Lesson | null> | null | undefined
	searchParams: { [key: string]: string | string[] | undefined }
	workshop: MinimalWorkshop | null
	abilitySeed?: ReactNode
	timings?: LessonTimings
} & (
	| { lessonType: 'solution'; lesson?: never }
	| { lessonType?: 'lesson' | 'exercise'; lesson: Lesson | null }
)) {
	if (lessonType !== 'solution' && !requestedLesson) {
		notFound()
	}

	const abilityLoader = timings.measure('ability', () =>
		getAbilityForResource(params.lesson, params.module, timings),
	)

	const ability = await abilityLoader
	// `getServerAuthSession` is request-cached, and the ability above already
	// read it, so this is not a second lookup.
	const session = await timings.measure('session', getServerAuthSession)
	const signedIn = Boolean(session?.session?.user?.id)
	timings.finish(
		{ lessonType, signedIn, canViewLesson: ability.canViewLesson },
		ability.canViewLesson ? renderTimingParts : accessTimingParts,
	)

	// Access comes from the workshop, product or entitlement ability. A lesson,
	// section or solution's own `state` is not an access gate: course sync and
	// the CMS keep children of published workshops in draft, so gating on it
	// locks out buyers.
	if (!ability.canViewLesson) {
		redirect(
			deniedRedirectPath(
				params.module,
				lessonDenialReason({
					signedIn,
					isRegionRestricted: ability.isRegionRestricted,
					isPendingOpenAccess: ability.isPendingOpenAccess,
				}),
			),
		)
	}

	const solutionData =
		lessonType === 'solution' && ability.lessonId
			? await getExerciseSolution(ability.lessonId)
			: null
	const lesson =
		lessonType === 'solution' ? solutionData?.solution : requestedLesson
	if (!lesson) notFound()
	const problem = solutionData?.lesson

	const preview =
		!ability.canViewWorkshop &&
		isCrashCoursePreview(workshop?.id, problem ?? lesson)
	// Solution routes authorize the parent lesson. Only its approved walkthrough
	// belongs to the preview, even if a later sync changes the child relation.
	if (preview && problem && lesson.id !== CRASH_COURSE_PREVIEW.solutionId)
		notFound()
	const endOfPreview = preview && Boolean(problem)

	// Compile the lesson body only after the viewer is confirmed allowed to open
	// the lesson. Compilation can resolve embedded video playback IDs server-side
	// (see compile-mdx.tsx), so it must never run for an unauthorized viewer.
	//
	// Same treatment as articles: hand-authored dictionary links get the term's
	// definition on hover, and the auto-linker fills the gaps an author left —
	// terms are linked whether or not someone remembered to link them. Existing
	// links are never touched (the plugin skips `link` nodes) and each term is
	// auto-linked at most once per lesson.
	//
	// The dictionary is fetched from GitHub and does fail (504s observed), so it
	// is strictly best-effort: hover cards are a nicety, and paid course material
	// must never fail to render because a third-party read timed out. On failure
	// the links stay plain links.
	const mdxContentPromise = timings.measure('dictionary', getAiCodingDictionary)
		.then(({ entries }) => entries)
		.catch(async (error) => {
			await log.warn('lesson.dictionary.unavailable', {
				lessonId: lesson.id,
				error: error instanceof Error ? error.message : String(error),
			})
			return null
		})
		.then((entries) =>
			timings.measure('compileMdx', () =>
				compileMDX(
					lesson?.fields?.body || '',
					{},
					{},
					{
						lessonId: lesson.id,
						// Request-bound route: the prerequisites block may render its
						// remembered collapse state from the cookie.
						prerequisitesStateCookie: true,
						...(workshop && ability.canViewWorkshop
							? { officeHoursWorkshopId: workshop.id }
							: {}),
						// Without the dictionary the auto-linker still links the pages
						// it knows (Sandcastle's docs), which need no fetch.
						dictionaryAutoLink: { entries: entries ?? [], maxLinks: 3 },
					},
				),
			),
		)

	// Per page, not in the (learn) layout: the headings belong to this lesson,
	// and the layout outlives a lesson change.
	return (
		<ActiveHeadingProvider>
			{/* The router scrolls a new lesson to this segment's first element, and
			    skips the scroll when that element is already on screen. The player
			    sits above the page in the (learn) layout, so without this the
			    target would be the toolbar under the video: arriving from the
			    bottom of a short lesson would leave the video scrolled off the top.
			    Pinned to the top of the layout's column, the target includes the
			    player. Keep it the page's first element. */}
			<div
				aria-hidden
				className="pointer-events-none absolute inset-x-0 top-0 h-px"
			/>
			{abilitySeed}
			{/* Before <main>, not inside it: before hydration it holds the player's
			    place, and the layout's player then takes that same place above
			    the page. Inside <main> the handover moved <main>'s top down by
			    the player's height, a layout shift on every load. */}
			<LessonVideoRegistration
				workshopId={workshop?.id}
				endOfPreview={endOfPreview}
				lesson={lesson}
				params={params}
				lessonType={lessonType}
				timings={timings}
			/>
			{/* Clips full-width rules drawn from inside the prose (the quiz's) at
			    the column's edges. */}
			<main className="w-full overflow-x-clip">
				<ContentReadTracker
					contentId={lesson.id}
					contentType={lessonType === 'solution' ? 'solution' : 'lesson'}
					contentSlug={String(lesson.fields?.slug ?? params.lesson)}
					parentSlug={params.module}
				/>
				<LessonControls
					abilityLoader={abilityLoader}
					lesson={lesson}
					problem={problem}
					previewCourseHref={
						preview ? CRASH_COURSE_PREVIEW.courseHref : undefined
					}
					moduleSlug={params.module}
				/>
				{/* Centred: the lesson column is uncapped, wider than this. */}
				<div className="relative container mx-auto max-w-(--breakpoint-xl) px-5 md:px-10 lg:px-14">
					<div className="relative z-10">
						<article className="">
							<LessonTitle lesson={lesson} />
							{lesson?.fields?.body && lesson?.fields?.body?.length > 300 && (
								<PostToC
									markdown={lesson?.fields?.body}
									className="top-0 -mx-5 mb-5 md:-mx-10 lg:-mx-14"
								/>
							)}
							<Suspense
								fallback={
									// A full screen tall, so a lesson that mounts before its body
									// arrives can't collapse the page. A short page lets the
									// router think the new lesson's top is already on screen,
									// and it skips scrolling to it.
									<div className="flex min-h-screen flex-col gap-3">
										<Skeleton className="dark:bg-foreground/10 bg-foreground/5 h-12 w-full rounded" />
										<Skeleton className="dark:bg-foreground/10 bg-foreground/5 h-5 w-2/3 rounded" />
										<Skeleton className="dark:bg-foreground/10 bg-foreground/5 h-5 w-1/2 rounded" />
									</div>
								}
							>
								<LessonBody
									lesson={lesson}
									abilityLoader={abilityLoader}
									mdxContentPromise={mdxContentPromise}
									workshop={workshop}
									signedIn={signedIn}
								/>
							</Suspense>
							<TranscriptContainer
								lessonId={lesson?.id}
								abilityLoader={abilityLoader}
								timings={timings}
							/>
						</article>
					</div>
				</div>
				{endOfPreview ? (
					<section className="bg-card mt-8 border-t">
						<div className="mx-auto flex max-w-prose flex-col items-start gap-4 px-[18px] py-12 sm:px-11">
							<h2 className={TYPE.panelTitle}>
								Ready to build a bigger feature?
							</h2>
							<p className={TYPE.body}>
								In the full AI Coding Crash Course, you’ll turn a plan into
								small tickets, work through them with your agent and hand off to
								a fresh session without losing track of the goal.
							</p>
							<Link
								href={CRASH_COURSE_PREVIEW.courseHref}
								className={cn(
									WORKSHOP_CTA_BUTTON,
									'inline-flex items-center focus-visible:ring-ring focus-visible:ring-2 focus-visible:ring-offset-2',
								)}
							>
								Get the full Crash Course
							</Link>
						</div>
					</section>
				) : (
					<Suspense fallback={null}>
						<UpNext
							className="rounded-none border-x-0 border-t border-b-0"
							currentResourceId={lesson?.id}
							abilityLoader={abilityLoader}
						/>
					</Suspense>
				)}
			</main>
		</ActiveHeadingProvider>
	)
}

async function TranscriptContainer({
	lessonId,
	className,
	abilityLoader,
	timings,
}: {
	lessonId: string
	className?: string
	timings: LessonTimings
	abilityLoader: Promise<
		Omit<AbilityForResource, 'canView'> & {
			canViewWorkshop: boolean
			canViewLesson: boolean
			isPendingOpenAccess: boolean
		}
	>
}) {
	const transcriptLoader = timings.measure('transcript', () =>
		getCachedLessonVideoTranscript(lessonId),
	)

	return (
		<div className={cn('pt-4', className)}>
			<Suspense fallback={<div className="p-5"></div>}>
				<Transcript
					transcriptLoader={transcriptLoader}
					abilityLoader={abilityLoader}
				/>
			</Suspense>
		</div>
	)
}

/**
 * Hands this lesson's video (or `null`) to the player in the (learn) layout.
 * Awaited, never behind Suspense: the host must not keep playing the previous
 * lesson under this one. Only reached after LessonPage's access check, so the
 * playback ID travels exactly as far as it did as a player prop.
 */
async function LessonVideoRegistration({
	lesson,
	lessonType,
	params,
	workshopId,
	endOfPreview,
	timings,
}: {
	workshopId?: string
	endOfPreview: boolean
	lesson: Lesson
	lessonType: 'lesson' | 'exercise' | 'solution'
	params: { module: string; lesson: string }
	timings: LessonTimings
}) {
	const [videoPlaybackResource, savedPosition, sessionExtract] =
		await timings.measure('videoRegistration', () =>
			Promise.all([
				timings.measure('videoPlaybackResource', () =>
					getLessonVideoPlaybackResource(lesson.id),
				),
				timings.measure('videoSavedPosition', () =>
					getPlaybackPositionForResource(lesson.id),
				),
				timings.measure('videoSessionExtract', () =>
					getLessonSessionExtract(lesson.id),
				),
			]),
		)
	const [playback, sessionSkillLinks] = await timings.measure(
		'videoPlaybackSetup',
		() =>
			Promise.all([
				videoPlaybackResource
					? getSignedLessonPlayback({
							lessonId: lesson.id,
							workshopId,
							moduleSlug: params.module,
							lessonSlug: params.lesson,
							video: videoPlaybackResource,
						})
					: null,
				getSessionSkillLinks(sessionExtract),
			]),
	)
	const muxPlaybackId = playback?.muxPlaybackId ?? null
	const videoResourceReference = lesson.resources?.find(({ resource }) => {
		return resource.type === 'videoResource'
	})

	void log.debug('lesson.player.video-resource.loaded', {
		lessonId: lesson.id,
		lessonSlug: lesson.fields?.slug,
		lessonType,
		moduleSlug: params.module,
		videoResourceId: videoPlaybackResource?.id,
		videoResourceReferenceId: videoResourceReference?.resourceId,
		hasMuxPlaybackId: Boolean(muxPlaybackId),
		chapterCount: videoPlaybackResource?.chapters?.length ?? 0,
	})

	return (
		<LessonVideoSource
			video={
				muxPlaybackId
					? {
							resource: lesson,
							...(endOfPreview
								? { previewCourseHref: CRASH_COURSE_PREVIEW.courseHref }
								: {}),
							muxPlaybackId,
							tokens: playback?.tokens,
							chapters: videoPlaybackResource?.chapters ?? null,
							savedPosition,
							moduleSlug: params.module,
							sessionExtract,
							sessionSkillLinks,
							thumbnailUrl: videoResourceReference
								? `${env.NEXT_PUBLIC_URL}/api/thumbnails?videoResourceId=${videoResourceReference.resourceId}&time=${lesson.fields?.thumbnailTime || 0}`
								: null,
						}
					: null
			}
		/>
	)
}

async function LessonTitle({ lesson }: { lesson: Lesson | null }) {
	if (!lesson) return null

	return (
		<div>
			{/* <Badge
				className="mb-1 border-none bg-transparent px-0 text-xs uppercase opacity-75"
				variant="outline"
			>
				{lesson.type}
			</Badge> */}
			<h1 className="mb-8 text-3xl font-bold sm:text-3xl lg:text-4xl dark:text-white">
				{lesson.fields?.title}
			</h1>
		</div>
	)
}
