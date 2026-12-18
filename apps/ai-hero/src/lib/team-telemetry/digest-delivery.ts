import 'server-only'

import { env } from '@/env.mjs'
import { requireLiveEffect } from '@/lib/preview-effects'
import {
	TeamTelemetryUnavailableError,
	TelemetryDeliveryPort,
} from '@ai-hero/team-telemetry'
import { Effect, Layer } from 'effect'

// A lost or gateway-timed-out response may follow acceptance. Keep the claim in that case.
export class UnconfirmedDigestDelivery extends TeamTelemetryUnavailableError {}

const PRE_DISPATCH_ERROR_CODES = new Set([
	'ECONNREFUSED',
	'ENOTFOUND',
	'EAI_AGAIN',
	'EHOSTUNREACH',
	'ENETUNREACH',
	'ERR_INVALID_URL',
])

const DEFINITE_NON_DELIVERY_STATUSES = new Set([
	400, 401, 403, 404, 413, 422, 429,
])

function isConfirmedPreDispatchError(error: unknown): boolean {
	let current: unknown = error
	for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
		const code = (current as { code?: unknown }).code
		if (typeof code === 'string' && PRE_DISPATCH_ERROR_CODES.has(code))
			return true
		current = (current as { cause?: unknown }).cause
	}
	return false
}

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
				}).catch((error) => {
					if (isConfirmedPreDispatchError(error))
						throw new TeamTelemetryUnavailableError()
					throw new UnconfirmedDigestDelivery()
				})
				const result = await response.json().catch(() => null)
				if (!response.ok) {
					if (
						(typeof result?.ErrorCode === 'number' && result.ErrorCode !== 0) ||
						DEFINITE_NON_DELIVERY_STATUSES.has(response.status)
					)
						throw new TeamTelemetryUnavailableError()
					throw new UnconfirmedDigestDelivery()
				}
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
