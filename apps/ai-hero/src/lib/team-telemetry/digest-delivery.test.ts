import {
	TeamTelemetryUnavailableError,
	TelemetryDeliveryPort,
	type WeeklyDigestMessage,
} from '@ai-hero/team-telemetry'
import { Effect } from 'effect'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { postmarkDigestDelivery } from './digest-delivery'

vi.mock('@/env.mjs', () => ({
	env: {
		POSTMARK_API_KEY: 'fixture-key',
		NEXT_PUBLIC_SUPPORT_EMAIL: 'support@example.test',
	},
}))

const request = vi.fn()
const message: WeeklyDigestMessage = {
	to: 'owner@example.test',
	subject: 'Progress',
	textBody: 'Progress',
	htmlBody: '<p>Progress</p>',
	tag: 'team-telemetry-weekly-digest',
	metadata: { teamId: 'pool', weekKey: '2026-W51' },
	attachment: {
		name: 'aihero-team-progress-2026-12-18.csv',
		contentBase64: Buffer.from('email\r\nlearner@example.test\r\n').toString(
			'base64',
		),
		contentType: 'text/csv; charset=utf-8',
	},
}

const send = Effect.gen(function* () {
	const delivery = yield* TelemetryDeliveryPort
	yield* delivery.sendWeeklyDigest(message)
}).pipe(Effect.provide(postmarkDigestDelivery))

beforeEach(() => {
	request.mockReset()
	vi.stubEnv('VERCEL_ENV', 'production')
	vi.stubGlobal('fetch', request)
})
afterEach(() => {
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
})

it('sends the attachment on the outbound stream', async () => {
	request.mockResolvedValue(Response.json({ ErrorCode: 0 }))
	await Effect.runPromise(send)
	expect(request).toHaveBeenCalledWith(
		'https://api.postmarkapp.com/email',
		expect.objectContaining({
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/json',
				'X-Postmark-Server-Token': 'fixture-key',
			},
		}),
	)
	expect(JSON.parse(request.mock.calls[0]?.[1].body)).toEqual({
		From: 'AI Hero <support@example.test>',
		To: message.to,
		Subject: message.subject,
		HtmlBody: message.htmlBody,
		TextBody: message.textBody,
		Tag: message.tag,
		Metadata: message.metadata,
		MessageStream: 'outbound',
		Attachments: [
			{
				Name: message.attachment.name,
				Content: message.attachment.contentBase64,
				ContentType: message.attachment.contentType,
			},
		],
	})
})

it('refuses preview before contacting the provider', async () => {
	vi.stubEnv('VERCEL_ENV', 'preview')
	expect(await Effect.runPromise(Effect.flip(send))).toBeInstanceOf(
		TeamTelemetryUnavailableError,
	)
	expect(request).not.toHaveBeenCalled()
})

it('redacts rejected and unconfirmed sends', async () => {
	const sensitive = 'fixture-key owner@example.test'
	request
		.mockResolvedValueOnce(new Response(sensitive, { status: 503 }))
		.mockResolvedValueOnce(
			Response.json({ ErrorCode: 300, Message: sensitive }),
		)
		.mockResolvedValueOnce(new Response(sensitive))
		.mockRejectedValueOnce(new Error(sensitive))
	for (let i = 0; i < 4; i++) {
		const error = await Effect.runPromise(Effect.flip(send))
		expect(error).toBeInstanceOf(TeamTelemetryUnavailableError)
		expect(String(error) + JSON.stringify(error)).not.toMatch(
			/fixture-key|example.test/,
		)
	}
})
