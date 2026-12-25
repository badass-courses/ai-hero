'use client'

import * as React from 'react'
import { createPortal } from 'react-dom'
import { PanelRightOpen } from 'lucide-react'
import Image from 'next/image'
import { PlayerContainerSkeleton } from '@/components/player-skeleton'
import { useDocumentPictureInPicture } from '@/hooks/use-document-picture-in-picture'
import type { SessionExtract } from '@/lib/session-extract'
import type { PlaybackTokens } from '@/lib/signed-playback'

import type { ContentResource, VideoChapter } from '@coursebuilder/core/schemas'
import { VideoPlayerOverlayProvider } from '@coursebuilder/ui/hooks/use-video-player-overlay'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@coursebuilder/ui'
import { cn } from '@coursebuilder/ui/utils/cn'

import { AuthedVideoPlayer } from './authed-video-player'
import type { SignedLessonDetails } from './use-signed-playback'
import {
	SESSION_PANEL_HIDDEN_ATTRIBUTE,
	SESSION_PANEL_HIDDEN_KEY,
} from './session-panel-boot'
import {
	SessionExtractPanel,
	SessionExtractStrip,
} from './session-extract-panel'
import VideoPlayerOverlay from './video-player-overlay'

/** What a lesson page hands the player, after its own access check. */
export type LessonVideo = {
	resource: ContentResource
	previewCourseHref?: string
	muxPlaybackId: string
	tokens?: PlaybackTokens
	/** Present only when the playback id is signed; lets the player renew. */
	signed?: SignedLessonDetails
	chapters: VideoChapter[] | null
	/** The server's saved position on this request, in seconds. */
	savedPosition: number | null
	moduleSlug: string
	/** Blurred behind the skeleton before the player hydrates. */
	thumbnailUrl: string | null
	/** The agent session the video drives, drawn beside the player. */
	sessionExtract?: SessionExtract | null
	/** Pages of the skills that session runs, by skill name key. */
	sessionSkillLinks?: Readonly<Record<string, string>>
}

type HostContext = {
	register: (video: LessonVideo | null) => void
	/** A page has registered, so the host draws the player (or nothing). */
	registered: boolean
}

const LessonPlayerHostContext = React.createContext<HostContext | null>(null)

// True while this lesson's session panel is hidden, so the toolbar can offer
// to bring it back. The panel never changes the player's size, so hiding it
// only frees the space it took.
const SessionPanelHiddenContext = React.createContext(false)

// Positions written in this tab, by resource id. The router cache can replay
// a page with the saved position from its first visit; back/forward resumes
// from here instead. Module scope, so leaving the lessons for the workshop
// page and coming back keeps it. Only written from media events, so the
// server's copy stays empty.
// It also wins over a server position that is newer: watch further on a phone,
// come back to this tab, and the lesson resumes where this tab left it. The
// page payload carries no timestamp to tell a fresh read from a replay, and
// resuming where this screen stopped is a fair answer, so that is accepted.
const sessionPositions = new Map<string, number>()

// A viewer can hide the session panel (learners who find it distracting, or
// on tiling window managers where pop-out does not help). The choice is per
// browser, and every tab follows it. The (learn) layout's boot script sets
// the <html> attribute before paint; it changes only here and on another
// tab's write, never from a render, so hydration cannot flash it off.
const sessionPanelListeners = new Set<() => void>()

function setSessionPanelHiddenAttribute(hidden: boolean) {
	document.documentElement.toggleAttribute(
		SESSION_PANEL_HIDDEN_ATTRIBUTE,
		hidden,
	)
}

function subscribeSessionPanel(onChange: () => void) {
	sessionPanelListeners.add(onChange)
	const onStorage = (event: StorageEvent) => {
		if (event.key !== SESSION_PANEL_HIDDEN_KEY) return
		setSessionPanelHiddenAttribute(event.newValue === '1')
		onChange()
	}
	window.addEventListener('storage', onStorage)
	return () => {
		sessionPanelListeners.delete(onChange)
		window.removeEventListener('storage', onStorage)
	}
}

// Set only when storage refused the last write: the choice then lasts for
// this page, and reads must not fall back to the stale stored value.
let pageOnlySessionPanelHidden: boolean | null = null

function readSessionPanelHidden() {
	if (pageOnlySessionPanelHidden !== null) return pageOnlySessionPanelHidden
	try {
		return window.localStorage.getItem(SESSION_PANEL_HIDDEN_KEY) === '1'
	} catch {
		return false
	}
}

function writeSessionPanelHidden(hidden: boolean) {
	try {
		if (hidden) window.localStorage.setItem(SESSION_PANEL_HIDDEN_KEY, '1')
		else window.localStorage.removeItem(SESSION_PANEL_HIDDEN_KEY)
		pageOnlySessionPanelHidden = null
	} catch {
		// Storage can be blocked or full; the choice then lasts for this page.
		pageOnlySessionPanelHidden = hidden
	}
	setSessionPanelHiddenAttribute(hidden)
	for (const listener of sessionPanelListeners) listener()
}

// The box the player and its skeleton share, so neither shifts the page.
// The width cap mirrors the height cap: with only max-h, a short viewport
// clamps the height while the width stays full, the box stops being 16:9,
// and Safari/Chrome each mangle the mismatch (cropped video, cut-off
// controls). Height-capped + width-capped keeps it a 16:9 that always fits.
const PLAYER_BOX =
	'aspect-video h-auto w-full max-w-full overflow-hidden md:max-h-[75svh] md:max-w-[calc(75svh*16/9)]'

// The player's size depends on the window alone: the column's width, capped
// at 75svh tall from `md`. Nothing about the lesson (a session panel, hidden
// or popped out) enters it, so a problem and its solution play at the same
// size. The session panel only takes black space the player was not using.
//
// "Beside" holds from `lg` when that spare space beside a height-capped
// player fits a 17rem panel: column ≥ 75svh × 16/9 + 17rem. A pure CSS
// container query, so it is settled at first paint. The panel then fills the
// spare space up to 28rem. Otherwise the panel opens from a strip under the
// player, as on phones. A browser that cannot evaluate the query keeps the
// strip, which never shrinks the player either.
// Tailwind needs these class strings whole, so they are spelled out below.
function VideoSection({
	children,
	aside,
	below,
}: {
	children: React.ReactNode
	/** Beside the player, flush right, when there is room for it. */
	aside?: React.ReactNode
	/** Under the player whenever the aside is not beside it. */
	below?: React.ReactNode
}) {
	return (
		<div className="@container">
			<section
				aria-label="video"
				className="dark relative flex flex-col border-b bg-black text-white lg:[@container(min-width:calc(75svh*16/9_+_17rem))]:flex-row dark:text-white"
			>
				<div className="relative flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center">
					{children}
				</div>
				{aside && (
					<div
						data-session-aside=""
						className="relative hidden shrink-0 border-l lg:[@container(min-width:calc(75svh*16/9_+_17rem))]:block lg:[@container(min-width:calc(75svh*16/9_+_17rem))]:w-[clamp(17rem,calc(100cqw_-_75svh*16/9),28rem)] [html[data-session-panel-hidden]_&]:hidden"
					>
						<div className="absolute inset-0">{aside}</div>
					</div>
				)}
				{below && (
					<div
						data-session-below=""
						className="border-t lg:[@container(min-width:calc(75svh*16/9_+_17rem))]:hidden [html[data-session-panel-hidden]_&]:hidden"
					>
						{below}
					</div>
				)}
			</section>
		</div>
	)
}

/**
 * The lesson player, owned by the `(learn)` layout so it outlives lesson
 * changes: the same `<mux-player>` and fullscreen element play every lesson,
 * and only the source swaps. Fullscreen and autoplay's play permission
 * therefore survive Continue and the autoplay countdown.
 *
 * It fetches nothing. Each lesson page registers its video (or `null`) through
 * `LessonVideoSource` once it has passed its access check, and the last
 * registration wins. Everything it holds is a plain value: suspending here
 * would hide the playing player behind a fallback.
 */
export function LessonPlayerHost({ children }: { children: React.ReactNode }) {
	// undefined until the first page registers.
	const [video, setVideo] = React.useState<LessonVideo | null | undefined>()
	const context = React.useMemo(
		() => ({ register: setVideo, registered: video !== undefined }),
		[video],
	)
	// The session panel can float in its own window.
	const sessionWindow = useDocumentPictureInPicture()
	// Server and first client render show the panel; a stored choice to hide
	// it applies right after hydration.
	const sessionPanelHidden = React.useSyncExternalStore(
		subscribeSessionPanel,
		readSessionPanelHidden,
		() => false,
	)
	// Where the panel does not fit beside the player, it opens in a bottom
	// sheet from a strip under it; a scroller of its own in the page would
	// trap scrolling.
	const [sessionSheetOpen, setSessionSheetOpen] = React.useState(false)
	const sessionPanel = video?.sessionExtract ? (
		<SessionExtractPanel
			extract={video.sessionExtract}
			skillLinks={video.sessionSkillLinks}
			onPopOut={
				sessionWindow.supported && !sessionWindow.pipWindow
					? () => void sessionWindow.open({ width: 420, height: 720 })
					: undefined
			}
			onHide={
				sessionWindow.pipWindow
					? undefined
					: () => writeSessionPanelHidden(true)
			}
		/>
	) : null
	const panelHiddenInline = Boolean(
		sessionPanel && sessionPanelHidden && !sessionWindow.pipWindow,
	)
	// A lesson without a session would leave the floating window empty.
	const hasSession = Boolean(video?.sessionExtract)
	const closeSessionWindow = sessionWindow.close
	React.useEffect(() => {
		if (!hasSession) closeSessionWindow()
	}, [hasSession, closeSessionWindow])

	return (
		<LessonPlayerHostContext value={context}>
			<SessionPanelHiddenContext value={panelHiddenInline}>
			{video && (
				<VideoPlayerOverlayProvider>
					<VideoSection
						// Hidden or popped out, nothing sits beside or under the player.
						// The toolbar brings a hidden panel back.
						aside={
							sessionWindow.pipWindow || panelHiddenInline
								? undefined
								: sessionPanel
						}
						below={
							video.sessionExtract &&
							!panelHiddenInline && (
								<SessionExtractStrip
									extract={video.sessionExtract}
									onOpen={() => setSessionSheetOpen(true)}
								/>
							)
						}
					>
						<AuthedVideoPlayer
							className={PLAYER_BOX}
							muxPlaybackId={video.muxPlaybackId}
							tokens={video.tokens}
							signed={video.signed}
							resource={video.resource}
							videoChapters={video.chapters}
							endOfPreview={Boolean(video.previewCourseHref)}
							savedPosition={video.savedPosition}
							sessionPositions={sessionPositions}
							moduleSlug={video.moduleSlug}
							moduleType="workshop"
							title={video.resource.fields?.title}
							// Inside the player so the end card survives fullscreen.
							// Pages redirect denied viewers before registering, so the
							// card only ever shows completion.
							overlay={
								<VideoPlayerOverlay
									previewCourseHref={video.previewCourseHref}
									resource={video.resource}
									moduleType="workshop"
									moduleSlug={video.moduleSlug}
								/>
							}
						/>
					</VideoSection>
				</VideoPlayerOverlayProvider>
			)}
			{video?.sessionExtract && (
				<Sheet open={sessionSheetOpen} onOpenChange={setSessionSheetOpen}>
					<SheetContent side="bottom" className="h-[70svh] p-0">
						<SheetHeader className="sr-only">
							<SheetTitle>Session on screen</SheetTitle>
						</SheetHeader>
						<SessionExtractPanel
							extract={video.sessionExtract}
							skillLinks={video.sessionSkillLinks}
						/>
					</SheetContent>
				</Sheet>
			)}
			{sessionWindow.pipWindow &&
				sessionPanel &&
				createPortal(sessionPanel, sessionWindow.pipWindow.document.body)}
			{children}
			</SessionPanelHiddenContext>
		</LessonPlayerHostContext>
	)
}

/**
 * Toolbar cell that brings back a session panel the viewer hid. Renders
 * nothing unless this lesson's panel is hidden.
 */
export function ShowSessionPanelButton() {
	const hidden = React.use(SessionPanelHiddenContext)
	if (!hidden) return null
	return (
		<button
			type="button"
			onClick={() => writeSessionPanelHidden(false)}
			aria-label="Show session panel"
			title="Show session panel"
			className="hover:bg-hover border-l-border text-foreground inline-flex h-10 items-center gap-2 border-l px-3 text-sm sm:h-12"
		>
			<PanelRightOpen className="text-muted-foreground size-4" aria-hidden />
			<span className="hidden sm:inline">Session panel</span>
		</button>
	)
}

/**
 * Registers this page's video with the host. Render it at the top level of
 * the page, outside any Suspense boundary: a registration that resolved later
 * would leave the previous lesson playing over this one.
 *
 * It never clears on unmount. Lesson → lesson swaps both pages in one commit,
 * so clearing would only flash an empty player; a page without a video
 * registers `null` instead.
 */
export function LessonVideoSource({ video }: { video: LessonVideo | null }) {
	const host = React.use(LessonPlayerHostContext)
	if (!host)
		throw new Error('LessonVideoSource must be inside LessonPlayerHost')
	const { register, registered } = host

	React.useLayoutEffect(() => {
		register(video)
	}, [register, video])

	// Before hydration the host has nothing yet; hold the player's place where
	// the host will draw it (directly above this page), so the server HTML has
	// the box and nothing shifts. Gone in the commit that registers.
	if (registered || !video) return null
	// The aside's place is held too, empty, so a player beside a panel does
	// not slide over when the host draws the real one.
	return (
		<VideoSection
			aside={video.sessionExtract ? <div className="h-full" /> : undefined}
			below={
				video.sessionExtract && (
					<SessionExtractStrip
						extract={video.sessionExtract}
						onOpen={() => {}}
					/>
				)
			}
		>
			{video.thumbnailUrl && (
				<Image
					src={video.thumbnailUrl}
					alt=""
					fill
					className="blur-xs absolute inset-0 z-0 h-full w-full object-cover opacity-20"
					priority
				/>
			)}
			<PlayerContainerSkeleton className="z-10 h-auto w-full bg-transparent md:max-h-[75svh] md:max-w-[calc(75svh*16/9)]" />
		</VideoSection>
	)
}
