import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	sendAnEmail: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
	scheduleProductEvents: vi.fn(),
	env: {
		NEXT_PUBLIC_SUPPORT_EMAIL: 'support@example.test',
		INBOUND_TRIAGE_HMAC_SECRET: 'test-signing-secret' as string | undefined,
	},
	limit: vi.fn(async () => ({
		success: true,
		limit: 3,
		remaining: 2,
		reset: 0,
	})),
}))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/lib/subscriber-marketing/product-events-live', () => ({
	scheduleProductEvents: mocks.scheduleProductEvents,
}))

vi.mock('@/env.mjs', () => ({
	env: mocks.env,
}))
vi.mock('@/server/logger', () => ({
	log: { info: mocks.info, warn: mocks.warn, error: mocks.error },
}))
vi.mock('@/server/redis-client', () => ({ redis: {} }))
vi.mock('@coursebuilder/utils/send-an-email', () => ({
	sendAnEmail: mocks.sendAnEmail,
}))
vi.mock('@upstash/ratelimit', () => ({
	Ratelimit: class {
		static slidingWindow() {
			return {}
		}
		limit = mocks.limit
	},
}))

import { sendTeamInquiry } from './team-inquiry-actions'
import { CRASH_COURSE_TEAM_INVOICE_SOURCE } from './team-inquiry-schema'
import {
	inquiry,
	seats,
	license,
	live,
	speaking,
} from './inquiry-fixtures.test-support'
import { verifyInboundInquirySignature } from './inquiry-transport'

const values = () => ({
	contact: inquiry.contact,
	payload: seats,
	context: { url: '/for-your-team' },
	message: 'Hello',
	website: '',
	timestamp: new Date(Date.now() - 5000).toISOString(),
})

beforeEach(() => {
	vi.clearAllMocks()
})

describe('team inquiry submission timing', () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'))
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it('returns an actionable error instead of success after an hour', async () => {
		const result = await sendTeamInquiry({
			...values(),
			payload: live,
			context: { source: 'training-partners', url: '/training-partners' },
			timestamp: new Date(Date.now() - 3600001).toISOString(),
		})

		expect(result).toEqual({
			error:
				'This form expired. Copy your answers before reloading the page, then send your inquiry again.',
		})
		expect(mocks.sendAnEmail).not.toHaveBeenCalled()
		expect(mocks.scheduleProductEvents).not.toHaveBeenCalled()
		expect(mocks.info).not.toHaveBeenCalled()
	})

	it('still silently drops submissions under three seconds', async () => {
		expect(
			await sendTeamInquiry({
				...values(),
				timestamp: new Date(Date.now() - 2999).toISOString(),
			}),
		).toEqual({ success: true })
		expect(mocks.sendAnEmail).not.toHaveBeenCalled()
		expect(mocks.scheduleProductEvents).not.toHaveBeenCalled()
		expect(mocks.info).toHaveBeenCalledOnce()
		expect(mocks.info).toHaveBeenCalledWith(
			'team_inquiry.spam.timing',
			expect.objectContaining({ timeDiff: 2999 }),
		)
	})

	it.each([5000, 3600001])(
		'still silently drops honeypot submissions aged %s ms',
		async (age) => {
			expect(
				await sendTeamInquiry({
					...values(),
					website: 'https://example.test',
					timestamp: new Date(Date.now() - age).toISOString(),
				}),
			).toEqual({ success: true })
			expect(mocks.sendAnEmail).not.toHaveBeenCalled()
			expect(mocks.scheduleProductEvents).not.toHaveBeenCalled()
			expect(mocks.info).toHaveBeenCalledOnce()
			expect(mocks.info).toHaveBeenCalledWith(
				'team_inquiry.spam.honeypot',
				expect.any(Object),
			)
		},
	)

	it.each([3000, 5000, 3600000])(
		'sends submissions aged %s ms, including both timing boundaries',
		async (age) => {
			expect(
				await sendTeamInquiry({
					...values(),
					timestamp: new Date(Date.now() - age).toISOString(),
				}),
			).toEqual({ success: true })
			expect(mocks.sendAnEmail).toHaveBeenCalledOnce()
			expect(mocks.scheduleProductEvents).toHaveBeenCalledOnce()
			expect(mocks.info).toHaveBeenCalledWith(
				'team_inquiry.submitted',
				expect.any(Object),
			)
		},
	)
})

describe('team inquiry email', () => {
	const boss = {
		source: CRASH_COURSE_TEAM_INVOICE_SOURCE,
		url: '/boss/ai-coding-crash-course',
	}
	it.each([0, 1, 2.5, 1001])(
		'rejects invoice seats %s after rate limiting',
		async (learnerSeats) => {
			expect(
				await sendTeamInquiry({
					...values(),
					context: boss,
					payload: { ...seats, requestKind: 'invoice', learnerSeats },
				}),
			).toEqual({ error: 'Enter a whole number of seats from 2 to 1,000.' })
			expect(mocks.limit).toHaveBeenCalledOnce()
			expect(mocks.sendAnEmail).not.toHaveBeenCalled()
		},
	)
	it('rejects forged invoice details', async () => {
		expect(
			await sendTeamInquiry({ ...values(), context: boss }),
		).toHaveProperty('error')
		expect(mocks.sendAnEmail).not.toHaveBeenCalled()
	})
	it('silently drops over-limit requests', async () => {
		mocks.limit.mockResolvedValueOnce({
			success: false,
			limit: 3,
			remaining: 0,
			reset: 0,
		})
		expect(await sendTeamInquiry(values())).toEqual({ success: true })
		expect(mocks.sendAnEmail).not.toHaveBeenCalled()
		expect(mocks.scheduleProductEvents).not.toHaveBeenCalled()
	})
	it.each([
		{
			payload: seats,
			subject: 'Team Seats · 5',
			events: 1,
			lane: 'team_sales_self_paced',
		},
		{
			payload: license,
			subject: 'Org License · 250',
			events: 1,
			lane: 'enterprise_org_license',
		},
		{
			payload: { ...live, companyCountryIso: 'DE' },
			subject: 'Live Training · DE',
			events: 0,
			lane: 'lane_2_partner_offload',
		},
		{
			payload: speaking,
			subject: 'Speaking & Events',
			events: 0,
			lane: 'lane_1_or_2_or_4_triage',
		},
	])(
		'signs and routes $subject',
		async ({ payload, subject, events, lane }) => {
			const forged = {
				...values(),
				payload,
				derived: { cartridgeLaneHint: 'forged' },
				submittedAt: 'forged',
			}
			expect(await sendTeamInquiry(forged)).toEqual({ success: true })
			const mail = mocks.sendAnEmail.mock.calls[0]![0]
			expect(mail).toMatchObject({
				Subject: '[' + subject + '] Test Company',
				To: 'support@example.test',
				ReplyTo: 'team@example.test',
			})
			const body: string = mail.componentProps.body
			expect(body).not.toContain('forged')
			const json = body
				.split('---INBOUND-TRIAGE-JSON-V1---\n')[1]!
				.split('\n')[0]!
			expect(
				verifyInboundInquirySignature(
					json,
					body.split('\n').at(-1),
					mocks.env.INBOUND_TRIAGE_HMAC_SECRET,
				),
			).toBe(true)
			expect(JSON.parse(json)).toMatchObject({
				payload,
				derived: { cartridgeLaneHint: lane },
			})
			expect(mocks.scheduleProductEvents).toHaveBeenCalledTimes(events)
			if (events)
				expect(mocks.scheduleProductEvents).toHaveBeenCalledWith(
					expect.any(Function),
					[
						expect.objectContaining({
							_tag: 'TeamIntent',
							intent: 'seats',
							sourceId: 'team-inquiry',
						}),
					],
				)
			expect(mocks.info).toHaveBeenCalledWith(
				'team_inquiry.submitted',
				expect.objectContaining({
					inquiryIntent: payload.inquiryIntent,
					cartridgeLaneHint: lane,
					learnerSeats: payload === seats ? 5 : undefined,
					companyCountryIso:
						payload.inquiryIntent === 'partner_live_training'
							? 'DE'
							: undefined,
					partnerRouteHint:
						payload.inquiryIntent === 'partner_live_training'
							? 'inovex_exclusive_3_2'
							: undefined,
				}),
			)
		},
	)
	it('delivers without a signature during secret rollout and logs the gap', async () => {
		const original = mocks.env.INBOUND_TRIAGE_HMAC_SECRET
		try {
			mocks.env.INBOUND_TRIAGE_HMAC_SECRET = undefined
			expect(await sendTeamInquiry(values())).toEqual({ success: true })
			expect(mocks.warn).toHaveBeenCalledWith(
				'team_inquiry.hmac_secret_missing',
				expect.any(Object),
			)
			expect(
				mocks.sendAnEmail.mock.calls[0]![0].componentProps.body,
			).not.toContain('---INBOUND-TRIAGE-SIG-V1---')
		} finally {
			mocks.env.INBOUND_TRIAGE_HMAC_SECRET = original
		}
	})
	it('rejects bad facts and malformed timestamps before delivery', async () => {
		for (const request of [
			{ ...values(), payload: { ...live, companyCountryIso: 'XX' } },
			{ ...values(), timestamp: 'bogus' },
			{
				...values(),
				contact: {
					...inquiry.contact,
					companyName: 'Company\nBcc: other@example.test',
				},
			},
		]) {
			expect(await sendTeamInquiry(request)).toHaveProperty('error')
		}
		expect(mocks.sendAnEmail).not.toHaveBeenCalled()
	})
	it('reports mail provider failure without recording intent', async () => {
		mocks.sendAnEmail.mockResolvedValueOnce({ ErrorCode: 400 })
		expect(await sendTeamInquiry(values())).toHaveProperty('error')
		expect(mocks.scheduleProductEvents).not.toHaveBeenCalled()
	})
})
