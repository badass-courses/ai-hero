import 'server-only'

import { courseBuilderAdapter, db } from '@/db'
import {
	contentResource,
	contentResourceResource,
	contentResourceTag as contentResourceTagTable,
} from '@/db/schema'
import { log } from '@/server/logger'
import { and, asc, eq, or } from 'drizzle-orm'
import readingTime from 'reading-time'

import {
	coverImageSourceOverride,
	githubSourceFieldOverrides,
} from './post-edit-field-overrides'
import { generateContentHash } from './post-utils'
import { createNewPostVersion, getPost, getVideoDuration } from './posts-query'
import { PostSchema, type Post, type PostAction, type PostUpdate } from './posts'
import { upsertPostToTypeSense } from './typesense-query'

function isErrorWithMessage(error: unknown): error is { message: string } {
	return (
		typeof error === 'object' &&
		error !== null &&
		'message' in error &&
		typeof (error as { message: string }).message === 'string'
	)
}

function getErrorMessage(error: unknown) {
	if (isErrorWithMessage(error)) return error.message
	return String(error)
}

export async function writePostUpdateToDatabase(input: {
	currentPost?: Post
	postUpdate: PostUpdate
	action: PostAction
	updatedById: string
}) {
	const {
		currentPost = await getPost(input.postUpdate.id),
		postUpdate,
		action = 'save',
		updatedById,
	} = input

	void log.info('post.update.start', {
		postId: postUpdate.id,
		action,
		updatedById,
		hasCurrentPost: !!currentPost,
		updateFields: Object.keys(postUpdate.fields),
	})

	if (!currentPost) {
		void log.error('post.update.not-found', {
			postId: postUpdate.id,
			action,
			updatedById,
		})
		throw new Error(`Post with id ${input.postUpdate.id} not found.`)
	}

	if (!postUpdate.fields.title) {
		void log.error('post.update.title.missing', {
			postId: postUpdate.id,
			action,
			updatedById,
		})
		throw new Error('Title is required')
	}

	// Slugs are intentionally NOT regenerated when the title changes — only an
	// explicit edit to the slug field changes the slug.
	let postSlug = currentPost.fields.slug

	if (
		postUpdate.fields.slug &&
		postUpdate.fields.slug !== currentPost.fields.slug
	) {
		postSlug = postUpdate.fields.slug
	}

	void log.debug('post.update.metadata.calculate', {
		currentTitle: currentPost.fields.title,
		newTitle: postUpdate.fields.title,
		currentSlug: currentPost.fields.slug,
		newSlug: postSlug,
	})

	const duration = await getVideoDuration(currentPost.resources)
	const timeToRead = Math.floor(
		readingTime(currentPost.fields.body ?? '').time / 1000,
	)

	const githubOverrides = githubSourceFieldOverrides(
		postUpdate.fields,
		currentPost,
	)

	const videoResourceId =
		postUpdate.videoResourceId ??
		currentPost.resources?.find(
			(resource) => resource.resource.type === 'videoResource',
		)?.resourceId

	const videoResource = videoResourceId
		? await courseBuilderAdapter.getVideoResource(videoResourceId)
		: null

	void log.debug('post.update.metadata.calculated', {
		duration,
		timeToRead,
		videoResourceId,
		hasVideoResource: !!videoResource,
		postId: currentPost.id,
	})

	try {
		void log.debug('post.update.db.write', {
			postId: currentPost.id,
			action,
		})
		await courseBuilderAdapter.updateContentResourceFields({
			id: currentPost.id,
			fields: {
				...currentPost.fields,
				...postUpdate.fields,
				postType: postUpdate.fields.postType ?? 'article',
				duration,
				timeToRead,
				slug: postSlug,
				...githubOverrides,
				...coverImageSourceOverride(postUpdate.fields, currentPost),
			},
		})
		void log.info('post.update.db.success', {
			postId: currentPost.id,
			action,
		})
	} catch (error) {
		void log.error('post.update.db.error', {
			postId: currentPost.id,
			action,
			error: getErrorMessage(error),
		})
		throw error
	}

	void log.debug('post.update.fetch', {
		postId: currentPost.id,
		action,
	})
	const updatedPostRaw = await db.query.contentResource.findFirst({
		where: and(
			or(eq(contentResource.id, currentPost.id)),
			eq(contentResource.type, 'post'),
		),
		with: {
			resources: {
				with: {
					resource: true,
				},
				orderBy: asc(contentResourceResource.position),
			},
			tags: {
				with: {
					tag: true,
				},
				orderBy: asc(contentResourceTagTable.position),
			},
		},
	})

	void log.debug('post.update.validate', {
		postId: currentPost.id,
		action,
	})
	const updatedPost = PostSchema.safeParse(updatedPostRaw)

	if (!updatedPost.success) {
		void log.error('post.update.validate.error', {
			postId: currentPost.id,
			action,
			error: updatedPost.error.message,
		})
		throw new Error(`Invalid post data after update for ${currentPost.id}`)
	}

	if (!updatedPost.data) {
		void log.error('post.update.not-found', {
			postId: currentPost.id,
			action,
		})
		throw new Error(`Post with id ${currentPost.id} not found after update.`)
	}

	const newContentHash = generateContentHash(updatedPost.data)
	const currentContentHash = currentPost.currentVersionId?.split('~')[1]

	if (newContentHash !== currentContentHash) {
		void log.info('post.update.version.changed', {
			postId: updatedPost.data.id,
			currentHash: currentContentHash,
			newHash: newContentHash,
		})
		await createNewPostVersion(updatedPost.data, updatedById)
	}

	void log.debug('post.update.typesense.start', {
		postId: updatedPost.data.id,
		action,
	})

	try {
		await upsertPostToTypeSense(updatedPost.data, action)
		void log.info('post.update.typesense.success', {
			postId: updatedPost.data.id,
			action,
		})
	} catch (error) {
		void log.warn('post.update.typesense.failed', {
			postId: updatedPost.data.id,
			action,
			error: getErrorMessage(error),
		})
		// Don't rethrow - let the post update succeed even if TypeSense fails
	}

	return updatedPost.data
}
