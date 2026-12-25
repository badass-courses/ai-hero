import config from '@/config'
import { getCohortWelcomeDetails } from '@/lib/cohort-welcome-details-query'
import { cohortWelcomeSubject } from '@/lib/cohort-welcome-details'
import WelcomeCohortEmail from '@/emails/welcome-cohort-email'
import WelcomeWorkshopEmail from '@/emails/welcome-workshop-email'
import { db } from '@/db'
import { purchases } from '@/db/schema'
import { env } from '@/env.mjs'
import { updatePurchaseFields } from '@/lib/purchase-fields-write'
import { log } from '@/server/logger'
import { eq } from 'drizzle-orm'
import { sendAnEmail } from '@/coursebuilder/send-email'
import { ContentResourceSchema } from '@coursebuilder/core/schemas'

import { getResourcePath } from '@coursebuilder/utils/resource-paths'

import { POST_PURCHASE_WELCOME_EMAIL_REQUESTED_EVENT } from '../events/post-purchase-async'
import { inngest } from '../inngest.server'

/** The purchase field that says this course's welcome went out. */
const welcomeSentField = (resourceId: string) =>
	`welcomeEmailSentAt_${resourceId.replace(/\W/g, '_')}`

const generateContentUrl = (
	resource: any,
	productType: string,
	workshopAvailability?: { availableNow: any[]; upcoming: any[] } | null,
) => {
	if (productType === 'cohort') {
		return `${process.env.NEXT_PUBLIC_URL}${getResourcePath('cohort', resource.fields?.slug || '', 'view')}`
	}

	const firstAvailableWorkshop = workshopAvailability?.availableNow[0]
	if (firstAvailableWorkshop) {
		const workshop = firstAvailableWorkshop as { fields?: { slug?: string } }
		return `${process.env.NEXT_PUBLIC_URL}${getResourcePath('workshop', workshop.fields?.slug || '', 'view')}`
	}

	return `${process.env.NEXT_PUBLIC_URL}${getResourcePath('workshop', resource.fields?.slug || '', 'view')}`
}

export const postPurchaseWelcomeEmail = inngest.createFunction(
	{
		id: 'post-purchase-welcome-email',
		name: 'Post Purchase Welcome Email',
		idempotency: 'event.data.purchaseId + "-" + event.data.resourceId',
		concurrency: {
			limit: 5,
		},
	},
	{ event: POST_PURCHASE_WELCOME_EMAIL_REQUESTED_EVENT },
	async ({ event, step }) => {
		const {
			purchaseId,
			userId,
			userEmail,
			userFirstName,
			resourceId,
			resourceType,
			resourceProductType,
			resourceData,
			workshopAvailability,
		} = event.data

		await step.run(`send welcome email for ${resourceId}`, async () => {
			// The idempotency key above only lasts a day.
			const sentField = welcomeSentField(resourceId)
			const purchase = await db.query.purchases.findFirst({
				where: eq(purchases.id, purchaseId),
				columns: { fields: true },
			})
			if (purchase?.fields?.[sentField]) {
				await log.info('post_purchase_welcome_email.already_sent', {
					purchaseId,
					userId,
					resourceId,
				})
				return
			}

			const parsedResource = ContentResourceSchema.parse(resourceData)
			const contentUrl = generateContentUrl(
				parsedResource,
				resourceProductType,
				workshopAvailability,
			)

			if (resourceProductType === 'cohort') {
				const welcomeDetails = await getCohortWelcomeDetails(resourceId, userId)
				await sendAnEmail({
					Component: WelcomeCohortEmail,
					componentProps: {
						welcomeDetails,
						cohortTitle:
							parsedResource.fields?.title || parsedResource.fields?.slug,
						url: contentUrl,
						availableNow: workshopAvailability?.availableNow || [],
						upcoming: workshopAvailability?.upcoming || [],
						userFirstName,
					},
					Subject: welcomeDetails
						? cohortWelcomeSubject(welcomeDetails, 'individual')
						: `Welcome to ${parsedResource.fields?.title || config.defaultTitle}!`,
					To: userEmail,
					ReplyTo: env.NEXT_PUBLIC_SUPPORT_EMAIL,
					From: env.NEXT_PUBLIC_SUPPORT_EMAIL,
					type: 'transactional',
					logAs: { message: 'cohort-welcome', userId },
				})
			} else {
				await sendAnEmail({
					Component: WelcomeWorkshopEmail,
					componentProps: {
						workshopTitle:
							parsedResource.fields?.title || parsedResource.fields?.slug,
						url: contentUrl,
						userFirstName,
					},
					Subject: `Welcome to ${parsedResource.fields?.title || config.defaultTitle}!`,
					To: userEmail,
					ReplyTo: env.NEXT_PUBLIC_SUPPORT_EMAIL,
					From: env.NEXT_PUBLIC_SUPPORT_EMAIL,
					type: 'transactional',
					logAs: { message: 'workshop-welcome', userId },
				})
			}

			// The email is out. Failing here would retry the step and send it again.
			await updatePurchaseFields({
				purchaseId,
				patch: { [sentField]: new Date().toISOString() },
			}).catch((error) =>
				log.error('post_purchase_welcome_email.mark_failed', {
					purchaseId,
					resourceId,
					error: error instanceof Error ? error.name : 'unknown',
				}),
			)

			await log.info('post_purchase_welcome_email.sent', {
				purchaseId,
				userId,
				resourceId,
				resourceType,
				resourceProductType,
			})
		})

		return { status: 'completed' }
	},
)
