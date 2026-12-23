import { db } from '@/db'
import { env } from '@/env.mjs'
import { verifyMuxSrtUrl } from '@/lib/mux-srt-signature'
import { getServerAuthSession } from '@/server/auth'
import { subject } from '@casl/ability'

const headers = { 'Cache-Control': 'private, no-store' }
const notFound = () => new Response(null, { status: 404, headers })

/** Serve the checked row directly. Course Builder's action also resolves slugs
 * and would do a second, unguarded lookup. */
export async function serveSrt(url: URL) {
	const id = url.searchParams.get('videoResourceId')
	if (!id) return notFound()

	const path = url.pathname.replace(/\/$/, '')
	const internal = path === '/api/coursebuilder/srt/internal'
	if (!internal && path !== '/api/coursebuilder/srt') return notFound()
	if (internal && !verifyMuxSrtUrl(env.NEXTAUTH_SECRET, url)) return notFound()

	// No learner client uses this endpoint. Require permission to edit this
	// particular video, not just the ability to create content.
	const auth = internal ? null : await getServerAuthSession()
	if (!internal && !auth?.session?.user) return notFound()
	const video = await db.query.contentResource.findFirst({
		where: (resource, { eq }) => eq(resource.id, id),
	})
	if (
		!video ||
		video.id !== id ||
		video.type !== 'videoResource' ||
		video.deletedAt !== null
	)
		return notFound()
	if (
		auth &&
		!auth.ability.can('update', subject('Content', { ...video, resources: [] }))
	)
		return notFound()

	const srt = video.fields?.srt
	if (typeof srt !== 'string' || !srt.trim()) return notFound()
	return new Response(srt, {
		headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' },
	})
}
