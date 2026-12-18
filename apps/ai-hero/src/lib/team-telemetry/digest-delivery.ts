import 'server-only'

import { env } from '@/env.mjs'
import { requireLiveEffect } from '@/lib/preview-effects'
import {
	TeamTelemetryUnavailableError,
	TelemetryDeliveryPort,
} from '@ai-hero/team-telemetry'
import { Effect, Layer } from 'effect'

// A lost response may follow acceptance. Keep the claim in that case.
export class UnconfirmedDigestDelivery extends TeamTelemetryUnavailableError {}

export const postmarkDigestDelivery = Layer.succeed(TelemetryDeliveryPort, {
	sendWeeklyDigest: (message) =>
		Effect.tryPromise({
			try: async () => {
				requireLiveEffect('email')
				const { attachment } = message
				const response = await fetch('https://api.postmarkapp.com/email', {
					method: 'POST',
					redirect: 'error',
					headers: {
						Accept: 'application/json',
						'Content-Type': 'application/json',
						'X-Postmark-Server-Token': env.POSTMARK_API_KEY,
					},
					body: JSON.stringify({
						From: `AI Hero <${env.NEXT_PUBLIC_SUPPORT_EMAIL}>`,
						To: message.to,
						Subject: message.subject,
						TextBody: message.textBody,
						HtmlBody: message.htmlBody,
						Tag: message.tag,
						MessageStream: 'outbound',
						Metadata: message.metadata,
						Attachments: [
							{
								Name: attachment.name,
								Content: attachment.contentBase64,
								ContentType: attachment.contentType,
							},
						],
					}),
				}).catch(() => {
					throw new UnconfirmedDigestDelivery()
				})
				if (!response.ok) throw new TeamTelemetryUnavailableError()
				const result = await response.json().catch(() => null)
				if (typeof result?.ErrorCode !== 'number')
					throw new UnconfirmedDigestDelivery()
				if (result.ErrorCode !== 0) throw new TeamTelemetryUnavailableError()
			},
			catch: (error) =>
				error instanceof UnconfirmedDigestDelivery
					? error
					: new TeamTelemetryUnavailableError(),
		}),
})
