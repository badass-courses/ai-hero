import { products } from '@/db/schema'
import { readCapacityPurchaseCount, remainingFromPurchaseCount } from '@/lib/purchase-count'
import BasicEmail from '@/emails/basic-email'
import { env } from '@/env.mjs'
import { NewEmailSchema } from '@/lib/emails'
import { getEmailSimple, updateEmailSimple } from '@/lib/emails-query'
import {
	attachReminderEmailToEvent,
	createAndAttachReminderEmailToEvent,
	detachReminderEmailFromEvent,
	getAllReminderEmails,
	getEvent,
	getEventPurchasers,
	getEventReminderEmails,
	updateReminderEmailHours,
} from '@/lib/events-query'
import { log } from '@/server/logger'
import { createTRPCRouter, procedure } from '@/trpc/api/trpc'
import { sendAnEmail } from '@/coursebuilder/send-email'
import { desc, eq } from 'drizzle-orm'
import { Liquid } from 'liquidjs'
import { z } from 'zod'

const startsAt = z.string().datetime({ offset: true }).nullable()
const publicEventFields = z.object({
	visibility: z.literal('public'),
	slug: z.string().min(1),
	title: z.string().min(1),
	startsAt: startsAt.optional(),
})

const publicEventCard = publicEventFields.omit({ visibility: true }).extend({
	productId: z.string(),
	productName: z.string(),
	eventId: z.string(),
	startsAt,
	quantityAvailable: z.number().int().positive(),
	hasPurchased: z.boolean(),
})

export const eventsRouter = createTRPCRouter({
	get: procedure.public({ reason: 'List public events with tickets available' })
		.output(z.array(publicEventCard))
		.query(async ({ ctx: { db, session } }) => {
			const userId = session?.user?.id
			const liveProducts = await db.query.products.findMany({
				columns: { id: true, name: true },
				where: (products, { eq, and, gt }) =>
					and(
						eq(products.type, 'live'),
						eq(products.status, 1),
						gt(products.quantityAvailable, 0),
					),
			})

			const cards = await Promise.all(
				liveProducts.map(async (product) => {
					const link = await db.query.contentResourceProduct.findFirst({
						columns: { resourceId: true },
						where: (link, { eq }) => eq(link.productId, product.id),
					})
					if (!link) return null

					const event = await db.query.contentResource.findFirst({
						columns: { id: true, fields: true },
						where: (resource, { and, eq }) =>
							and(eq(resource.id, link.resourceId), eq(resource.type, 'event')),
					})
					const fields = publicEventFields.safeParse(event?.fields)
					if (!event || !fields.success) return null

					const purchaseCount = await readCapacityPurchaseCount(product.id)
					const [stock] = await db
						.select({ quantityAvailable: products.quantityAvailable })
						.from(products)
						.where(eq(products.id, product.id))
					if (!stock) return null

					const quantityAvailable = remainingFromPurchaseCount(
						product.id,
						stock.quantityAvailable,
						purchaseCount,
					)
					if (quantityAvailable <= 0) return null

					const purchase = userId
						? await db.query.purchases.findFirst({
								columns: { id: true },
								where: (purchases, { eq, and }) =>
									and(
										eq(purchases.userId, userId),
										eq(purchases.productId, product.id),
									),
							})
						: undefined

					return {
						productId: product.id,
						productName: product.name,
						eventId: event.id,
						slug: fields.data.slug,
						title: fields.data.title,
						startsAt: fields.data.startsAt ?? null,
						quantityAvailable,
						hasPurchased: Boolean(purchase),
					}
				}),
			)

			return cards
				.filter((card): card is NonNullable<typeof card> => card !== null)
				.sort(
					(a, b) =>
						new Date(a.startsAt ?? 0).getTime() -
						new Date(b.startsAt ?? 0).getTime(),
				)
		}),
	// Reminders can expose learner addresses and send to an entire audience.
	getEventReminderEmails: procedure.admin()
		.input(z.object({ eventId: z.string() }))
		.query(async ({ input }) => {
			return await getEventReminderEmails(input.eventId)
		}),
	getAllReminderEmails: procedure.admin().query(async () => {
		return await getAllReminderEmails()
	}),
	attachReminderEmailToEvent: procedure.admin()
		.input(
			z.object({
				eventId: z.string(),
				emailId: z.string(),
				hoursInAdvance: z.number().optional().default(24),
			}),
		)
		.mutation(async ({ input }) => {
			return await attachReminderEmailToEvent(
				input.eventId,
				input.emailId,
				input.hoursInAdvance,
			)
		}),
	detachReminderEmailFromEvent: procedure.admin()
		.input(
			z.object({
				eventId: z.string(),
				emailId: z.string(),
			}),
		)
		.mutation(async ({ input }) => {
			return await detachReminderEmailFromEvent(input.eventId, input.emailId)
		}),
	createAndAttachReminderEmailToEvent: procedure.admin()
		.input(
			z.object({
				eventId: z.string(),
				input: NewEmailSchema,
				hoursInAdvance: z.number().optional().default(24),
			}),
		)
		.mutation(async ({ input }) => {
			return await createAndAttachReminderEmailToEvent(
				input.eventId,
				input.input,
				input.hoursInAdvance,
			)
		}),
	updateReminderEmailHours: procedure.admin()
		.input(
			z.object({
				eventId: z.string(),
				emailId: z.string(),
				hoursInAdvance: z.number().min(1).max(168),
			}),
		)
		.mutation(async ({ input }) => {
			return await updateReminderEmailHours(
				input.eventId,
				input.emailId,
				input.hoursInAdvance,
			)
		}),
	updateReminderEmail: procedure.admin()
		.input(
			z.object({
				emailId: z.string(),
				eventId: z.string(),
				hoursInAdvance: z.number().min(1).max(168),
				fields: NewEmailSchema.shape.fields,
			}),
		)
		.mutation(async ({ input }) => {
			const email = await getEmailSimple(input.emailId)
			if (!email) {
				throw new Error('Email not found')
			}

			await updateReminderEmailHours(
				input.eventId,
				input.emailId,
				input.hoursInAdvance,
			)

			return await updateEmailSimple({
				...email,
				id: input.emailId,
				fields: {
					...email.fields,
					...input.fields,
				},
			})
		}),
	previewReminderEmail: procedure.admin()
		.input(z.object({ eventId: z.string(), emailId: z.string() }))
		.query(async ({ input }) => {
			const event = await getEvent(input.eventId)
			if (!event) throw new Error('Event not found')

			const email = await getEmailSimple(input.emailId)
			if (!email) throw new Error('Email not found')

			const purchasers = await getEventPurchasers(input.eventId)

			const liquid = new Liquid()
			const sampleUser = purchasers[0] || {
				name: 'Attendee',
				email: 'attendee@example.com',
			}

			const renderedSubject = await liquid.parseAndRender(
				email.fields?.subject || '',
				{
					event,
					title: event.fields.title,
					url: `${env.NEXT_PUBLIC_URL}/events/${event.fields.slug}`,
					user: sampleUser,
				},
			)
			const renderedBody = await liquid.parseAndRender(
				email.fields?.body || '',
				{
					event,
					title: event.fields.title,
					url: `${env.NEXT_PUBLIC_URL}/events/${event.fields.slug}`,
					user: sampleUser,
				},
			)

			return {
				subject: renderedSubject,
				body: renderedBody,
				recipientCount: purchasers.length,
				recipients: purchasers.map((p) => ({
					name: p.name,
					email: p.email,
				})),
			}
		}),
	sendReminderEmailNow: procedure.admin()
		.input(z.object({ eventId: z.string(), emailId: z.string() }))
		.mutation(async ({ input }) => {
			const event = await getEvent(input.eventId)
			if (!event) throw new Error('Event not found')

			const email = await getEmailSimple(input.emailId)
			if (!email) throw new Error('Email not found')

			const purchasers = await getEventPurchasers(input.eventId)

			if (purchasers.length === 0) {
				return { sent: 0, errors: [] }
			}

			const liquid = new Liquid()
			const emailBody =
				email.fields?.body || 'Reminder: Your event is starting soon!'
			const emailSubject =
				email.fields?.subject || `Reminder: ${event.fields.title}`

			let sentCount = 0
			let errorCount = 0

			for (const purchaser of purchasers) {
				try {
					const parsedBody = await liquid.parseAndRender(emailBody, {
						event,
						title: event.fields.title,
						url: `${env.NEXT_PUBLIC_URL}/events/${event.fields.slug}`,
						user: purchaser,
					})
					const parsedSubject = await liquid.parseAndRender(emailSubject, {
						event,
						title: event.fields.title,
						user: purchaser,
					})

					await sendAnEmail({
						Component: BasicEmail,
						componentProps: { body: parsedBody },
						Subject: parsedSubject,
						To: purchaser.email,
						From: `${env.NEXT_PUBLIC_SITE_TITLE} <${env.NEXT_PUBLIC_SUPPORT_EMAIL}>`,
						type: 'transactional',
						logAs: { message: 'event-reminder', userId: purchaser.id },
					})
					sentCount++
				} catch (err) {
					await log.error('events.reminder.error', {
						eventId: input.eventId,
						emailId: input.emailId,
						recipientEmail: purchaser.email,
						error: err instanceof Error ? err.message : String(err),
					})
					errorCount++
				}
			}

			return { sent: sentCount, errorCount }
		}),
})
