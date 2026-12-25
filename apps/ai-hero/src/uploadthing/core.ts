import { db } from '@/db'
import { inngest } from '@/inngest/inngest.server'
import { getServerAuthSession } from '@/server/auth'
import { subject } from '@casl/ability'
import { createUploadthing, type FileRouter } from 'uploadthing/next'
import { z } from 'zod'

import { VIDEO_UPLOADED_EVENT } from '@coursebuilder/core/events/video'

const f = createUploadthing()
const videoParentTypes = new Set(['lesson', 'post', 'skill-changelog'])

export const ourFileRouter = {
	videoUploader: f({ video: { maxFileSize: '16GB', maxFileCount: 5 } })
		.input(
			z.object({
				parentResourceId: z.string().min(1).optional(),
			}),
		)
		.middleware(async ({ input }) => {
			const { session, ability } = await getServerAuthSession()
			if (!session?.user || !ability.can('create', 'Content')) {
				throw new Error('Unauthorized')
			}

			const { parentResourceId } = input
			const parent = parentResourceId
				? await db.query.contentResource.findFirst({
						where: (resource, { and, eq, isNull }) =>
							and(eq(resource.id, parentResourceId), isNull(resource.deletedAt)),
					})
				: undefined
			if (
				parentResourceId !== undefined &&
				(!parent ||
					parent.id !== parentResourceId ||
					parent.deletedAt !== null ||
					!videoParentTypes.has(parent.type) ||
					!ability.can('update', subject('Content', parent)))
			) {
				throw new Error('Unauthorized')
			}

			return {
				user: session.user,
				userId: session.user.id,
				...(parent && { parentResourceId: parent.id }),
			}
		})
		.onUploadComplete(async (opts) => {
			// The upload object also holds the request and the signed-in user.
			console.debug('Upload complete', {
				userId: opts.metadata.userId,
				fileKey: opts.file.key,
			})
			await inngest.send({
				name: VIDEO_UPLOADED_EVENT,
				data: {
					originalMediaUrl: opts.file.url,
					fileName: opts.file.name || 'untitled',
					title: opts.file.name || 'untitled',
					parentResourceId: opts.metadata.parentResourceId,
					fileKey: opts.file.key,
				},
				user: opts.metadata.user,
			})
			return {
				uploadedByUserId: opts.metadata.userId,
			}
		}),
} satisfies FileRouter

export type OurFileRouter = typeof ourFileRouter
