'use server'

import { headers } from 'next/headers'
import { scheduleProductEvents } from '@/lib/subscriber-marketing/product-events-live'
import { env } from '@/env.mjs'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'
import { sendAnEmail } from '@/coursebuilder/send-email'
import { Ratelimit } from '@upstash/ratelimit'

import { InquiryEmail, serializeInboundInquiry } from './inquiry-transport'
import {
	CRASH_COURSE_TEAM_INVOICE_SOURCE,
	TEAM_INVOICE_SEATS_ERROR,
	teamInquirySchema,
	teamInvoiceSeatsSchema,
	type TeamInquiryFormValues,
} from './team-inquiry-schema'

export async function sendTeamInquiry(input: TeamInquiryFormValues) {
	const submissionTime = new Date()
	try {
		const headersList = await headers()
		const ip = headersList.get('x-forwarded-for') || 'unknown'
		const userAgent = headersList.get('user-agent') || 'unknown'

		if (input.website) {
			await log.info('team_inquiry.spam.honeypot', { ip, userAgent })
			return { success: true }
		}
		const timeDiff = submissionTime.getTime() - Date.parse(input.timestamp)
		if (!Number.isFinite(timeDiff)) return { error: 'Invalid form timestamp.' }
		if (timeDiff < 3000) {
			await log.info('team_inquiry.spam.timing', { ip, userAgent, timeDiff })
			return { success: true }
		}
		if (timeDiff > 3600000) {
			return {
				error:
					'This form expired. Copy your answers before reloading the page, then send your inquiry again.',
			}
		}

		const ratelimit = new Ratelimit({
			redis,
			limiter: Ratelimit.slidingWindow(3, '24 h'),
		})
		const rateLimit = await ratelimit.limit(`team_inquiry_${ip}`)
		await log.info('team_inquiry.ratelimit', {
			ip,
			userAgent,
			limit: rateLimit.limit,
			remaining: rateLimit.remaining,
			reset: rateLimit.reset,
			withinLimit: rateLimit.success,
		})
		if (!rateLimit.success) return { success: true }

		const invoice = input.context?.source === CRASH_COURSE_TEAM_INVOICE_SOURCE
		if (
			invoice &&
			(input.payload?.inquiryIntent !== 'self_paced_seats' ||
				!teamInvoiceSeatsSchema.safeParse(input.payload.learnerSeats).success)
		) {
			return { error: TEAM_INVOICE_SEATS_ERROR }
		}
		const result = teamInquirySchema.safeParse(input)
		if (!result.success)
			return { error: result.error.issues[0]?.message || 'Invalid submission' }
		const { context, contact, message, timestamp, payload } = result.data
		if (
			invoice &&
			(payload.inquiryIntent !== 'self_paced_seats' ||
				payload.requestKind !== 'invoice' ||
				payload.products.length !== 1 ||
				payload.products[0] !== 'ai_coding_crash_course')
		) {
			return { error: 'Invalid invoice request.' }
		}
		const { subject, body, derived, signature } = serializeInboundInquiry(
			{
				schemaVersion: '2026-12-18.v1',
				submittedAt: submissionTime.toISOString(),
				sourcePage: context.url,
				contact,
				payload,
				message,
			},
			env.INBOUND_TRIAGE_HMAC_SECRET,
			invoice
				? { source: CRASH_COURSE_TEAM_INVOICE_SOURCE, loadedAt: timestamp }
				: undefined,
		)
		if (!signature)
			await log.warn('team_inquiry.hmac_secret_missing', {
				source: context.url,
			})

		const mail = await sendAnEmail({
			Component: InquiryEmail,
			componentProps: { body },
			Subject: subject,
			To: env.NEXT_PUBLIC_SUPPORT_EMAIL,
			ReplyTo: contact.email,
			type: 'transactional',
			logAs: { message: 'team-inquiry', userId: null },
		})
		if (mail?.ErrorCode) throw new Error('Inquiry mail delivery failed')

		if (
			payload.inquiryIntent === 'self_paced_seats' ||
			payload.inquiryIntent === 'org_license'
		) {
			scheduleProductEvents(
				async () => contact.email,
				[
					{
						_tag: 'TeamIntent',
						intent: 'seats',
						sourceId: 'team-inquiry',
						at: submissionTime.getTime(),
					},
				],
			)
		}
		await log.info('team_inquiry.submitted', {
			inquiryIntent: payload.inquiryIntent,
			cartridgeLaneHint: derived.cartridgeLaneHint,
			partnerRouteHint: derived.partnerRouteHint,
			learnerSeats:
				payload.inquiryIntent === 'self_paced_seats'
					? payload.learnerSeats
					: payload.inquiryIntent === 'org_license'
						? payload.estimatedSeats
						: undefined,
			companyCountryIso:
				payload.inquiryIntent === 'partner_live_training'
					? payload.companyCountryIso
					: undefined,
			source: invoice ? CRASH_COURSE_TEAM_INVOICE_SOURCE : context.url,
			url: context.url,
		})
		return { success: true }
	} catch (error) {
		await log.error('team_inquiry.error', {
			error: error instanceof Error ? error.message : 'Unknown error',
		})
		return { error: 'Unable to send inquiry. Please try again.' }
	}
}
