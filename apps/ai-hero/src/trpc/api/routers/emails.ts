import { revalidateTag } from 'next/cache'
import type { AppAbility } from '@/ability'
import { db } from '@/db'
import { contentResource, contentResourceResource } from '@/db/schema'
import { EmailSchema, NewEmailSchema } from '@/lib/emails'
import { createEmail, getEmail, getEmails } from '@/lib/emails-query'
import { addResourceToWorkshop } from '@/lib/workshops-query'
import { createTRPCRouter, protectedProcedure } from '@/trpc/api/trpc'
import { subject } from '@casl/ability'
import { TRPCError } from '@trpc/server'
import { and, eq } from 'drizzle-orm'
import { requireContentEditor } from '@/trpc/api/require-content-editor'
import { z } from 'zod'

/**
 * requireContentEditor lets in every contributor, whose update rule covers only
 * their own content, so changing a workshop needs a check on that workshop.
 */
async function requireWorkshopUpdate(
	ctx: { ability: AppAbility },
	workshopId: string,
) {
	const workshop = await db.query.contentResource.findFirst({
		where: and(
			eq(contentResource.id, workshopId),
			eq(contentResource.type, 'workshop'),
		),
		columns: { id: true, type: true, createdById: true },
	})
	if (
		!workshop ||
		ctx.ability.cannot('update', subject('Content', workshop))
	) {
		throw new TRPCError({ code: 'FORBIDDEN' })
	}
}

export const emailsRouter = createTRPCRouter({
	// Drafts and unpublished copy: content editors only (sec-20261111-003).
	getEmails: protectedProcedure.query(async ({ ctx }) => {
		if (!ctx.ability.can('create', 'Content')) {
			throw new TRPCError({ code: 'FORBIDDEN' })
		}
		return await getEmails()
	}),

	createEmail: protectedProcedure
		.input(NewEmailSchema)
		.mutation(async ({ ctx, input }) => {
			requireContentEditor(ctx)
			const email = await createEmail(input)
			revalidateTag('emails', 'max')
			return email
		}),

	getEmail: protectedProcedure
		.input(z.string())
		.query(async ({ ctx, input }) => {
			if (!ctx.ability.can('create', 'Content')) {
				throw new TRPCError({ code: 'FORBIDDEN' })
			}
			return await getEmail(input)
		}),

	addEmailToWorkshop: protectedProcedure
		.input(
			z.object({
				workshopId: z.string(),
				emailId: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			requireContentEditor(ctx)
			await requireWorkshopUpdate(ctx, input.workshopId)
			const email = await getEmail(input.emailId)
			if (!email) {
				throw new Error('Email not found')
			}
			if (ctx.ability.cannot('update', subject('Content', email))) {
				throw new TRPCError({ code: 'FORBIDDEN' })
			}

			const result = await addResourceToWorkshop({
				resource: email,
				workshopId: input.workshopId,
			})

			revalidateTag('workshop', 'max')
			revalidateTag('workshops', 'max')
			revalidateTag(input.workshopId, 'max')

			return result
		}),

	removeEmailFromWorkshop: protectedProcedure
		.input(
			z.object({
				workshopId: z.string(),
				emailId: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			requireContentEditor(ctx)
			await requireWorkshopUpdate(ctx, input.workshopId)
			const result = await db
				.delete(contentResourceResource)
				.where(
					and(
						eq(contentResourceResource.resourceOfId, input.workshopId),
						eq(contentResourceResource.resourceId, input.emailId),
					),
				)

			revalidateTag('workshop', 'max')
			revalidateTag('workshops', 'max')
			revalidateTag(input.workshopId, 'max')

			return result
		}),
})
