'use server'

import { headers } from 'next/headers'
import { scheduleProductEvents } from '@/lib/subscriber-marketing/product-events-live'
import BasicEmail from '@/emails/basic-email'
import { env } from '@/env.mjs'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'
import { sendAnEmail } from '@coursebuilder/utils/send-an-email'
import { Ratelimit } from '@upstash/ratelimit'
import { formatInTimeZone } from 'date-fns-tz'
import sanitizeHtml from 'sanitize-html'

import {
	CRASH_COURSE_TEAM_INVOICE_SOURCE,
	TEAM_INVOICE_SEATS_ERROR,
	getTeamInquirySchema,
	teamInvoiceSeatsSchema,
	type TeamInquiryContext,
	type TeamInquiryFormValues,
} from './team-inquiry-schema'

export type SendTeamInquiryOptions = TeamInquiryFormValues & {
	context?: TeamInquiryContext
}

export async function sendTeamInquiry({
	name,
	email,
	companyName,
	teamSize: submittedTeamSize,
	invoiceSeatCount,
	message,
	country,
	trainingType,
	website,
	timestamp,
	context,
}: SendTeamInquiryOptions) {
	const submissionTime = new Date()
	const isCrashCourseInvoice =
		context?.source === CRASH_COURSE_TEAM_INVOICE_SOURCE
	const teamSize = isCrashCourseInvoice ? undefined : submittedTeamSize
	try {
		const headersList = await headers()
		const ip = headersList.get('x-forwarded-for') || 'unknown'
		const userAgent = headersList.get('user-agent') || 'unknown'

		// Check honeypot
		if (website) {
			await log.info('team_inquiry.spam.honeypot', {
				ip,
				userAgent,
				email,
				companyName,
				...(teamSize === undefined ? {} : { teamSize }),
			})
			return { success: true }
		}

		// Validate submission timing
		const startTime = new Date(timestamp)
		const timeDiff = submissionTime.getTime() - startTime.getTime()

		if (timeDiff < 3000) {
			await log.info('team_inquiry.spam.timing', {
				ip,
				userAgent,
				email,
				companyName,
				timeDiff,
				timestamp,
				submissionTime: submissionTime.toISOString(),
			})
			return { success: true }
		}

		if (timeDiff > 3600000) {
			return {
				error:
					'This form expired. Copy your answers before reloading the page, then send your inquiry again.',
			}
		}

		let invoiceSeats: number | undefined
		if (isCrashCourseInvoice) {
			const seats = teamInvoiceSeatsSchema.safeParse(invoiceSeatCount)
			if (!seats.success) return { error: TEAM_INVOICE_SEATS_ERROR }
			invoiceSeats = seats.data
		} else if (!teamSize) {
			return { error: 'Choose a team size' }
		}

		// Rate limiting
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

		if (!rateLimit.success) {
			return { success: true }
		}

		let partnerDetails = ''
		if (context?.source === 'training-partners') {
			const validation = getTeamInquirySchema(context.source).safeParse({
				name,
				email,
				companyName,
				teamSize,
				message,
				country,
				trainingType,
				website,
				timestamp,
			})
			if (!validation.success) {
				return {
					error: validation.error.issues[0]?.message || 'Invalid submission',
				}
			}
			partnerDetails = `Country: ${sanitizeHtml(validation.data.country || '')}
      Training type: ${validation.data.trainingType}`
		}

		// Only send email if we pass all spam checks
		const requestDetails =
			invoiceSeats === undefined
				? `Team Size: ${teamSize}`
				: `Crash Course seats requested: ${invoiceSeats}
      Received (Pacific): ${formatInTimeZone(submissionTime, 'America/Los_Angeles', 'yyyy-MM-dd h:mm:ss a zzz')}`
		const body = `
      Name: ${name}
      Company: ${companyName}
      ${requestDetails}
      Email: ${email}
      ${partnerDetails}
      Message: ${message ? sanitizeHtml(message) : 'No message provided'}
      
      Source: ${context?.source || 'Direct'}
      URL: ${context?.url || 'N/A'}
      Submission Time: ${submissionTime.toISOString()}
      Form Load Time: ${timestamp}
      IP: ${ip}
      User Agent: ${userAgent}
    `

		await sendAnEmail({
			Component: BasicEmail,
			componentProps: {
				body,
				messageType: 'transactional',
			},
			Subject:
				context?.source === 'training-partners'
					? `Training partners inquiry from ${companyName} (${teamSize} employees)`
					: invoiceSeats !== undefined
						? `Crash Course team invoice request from ${companyName} (${invoiceSeats} seats)`
						: `Team Inquiry from ${companyName} (${teamSize} employees)`,
			To: env.NEXT_PUBLIC_SUPPORT_EMAIL,
			ReplyTo: email,
			type: 'transactional',
		})

		scheduleProductEvents(
			async () => email,
			[
				{
					_tag: 'TeamIntent',
					intent: 'seats',
					sourceId: 'team-inquiry',
					at: Date.now(),
				},
			],
		)

		// Log successful submission
		await log.info('team_inquiry.submitted', {
			ip,
			userAgent,
			email,
			companyName,
			...(invoiceSeats === undefined
				? { teamSize }
				: { invoiceSeatCount: invoiceSeats }),
			country,
			trainingType,
			source: context?.source || 'Direct',
			url: context?.url,
		})

		return { success: true }
	} catch (error: any) {
		// Log actual errors
		await log.error('team_inquiry.error', {
			error: error.message,
			stack: error.stack,
		})
		return { error: 'Unable to send inquiry. Please try again.' }
	}
}
