import type { GA4EventParam, GA4MeasurementPayload } from '@/lib/ga4-measurement'
import type { GA4Identity } from '@/utils/ga4-identity'

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function stringValue(value: unknown) {
	if (typeof value !== 'string') return undefined
	const trimmed = value.trim()
	return trimmed.length > 0 ? trimmed : undefined
}

export function resolvePurchaseGA4ClientId(fields: unknown) {
	const record = isRecord(fields) ? fields : {}
	const attribution = isRecord(record.attribution) ? record.attribution : {}
	const ga = isRecord(attribution.ga) ? attribution.ga : {}
	return stringValue(ga.clientId) ?? stringValue(record.gaClientId)
}

/**
 * GA4 joins a server event to a browser session only within 24 hours of the
 * session's start. The session id is that start time in Unix seconds.
 * https://developers.google.com/analytics/devguides/collection/protocol/ga4/use-cases#session_attribution
 */
const SESSION_JOIN_WINDOW_SECONDS = 24 * 60 * 60

function joinableSessionId(sessionId: string | undefined, now: Date) {
	if (!sessionId) return undefined
	const ageSeconds = now.getTime() / 1000 - Number(sessionId)
	return ageSeconds <= SESSION_JOIN_WINDOW_SECONDS ? sessionId : undefined
}

export function buildGA4PurchasePayload(input: {
	identity: GA4Identity
	userId: string
	purchaseId: string
	totalAmount: number
	product?: { id: string; name?: string | null } | null
	now?: Date
}): GA4MeasurementPayload {
	const sessionId = joinableSessionId(
		input.identity.sessionId,
		input.now ?? new Date(),
	)
	return {
		client_id: input.identity.clientId,
		user_id: input.userId,
		events: [
			{
				name: 'purchase',
				params: {
					...(sessionId && { session_id: sessionId }),
					// Time since the last browser event is unknown here; Google's own
					// examples send 100.
					engagement_time_msec: 100,
					transaction_id: input.purchaseId,
					value: input.totalAmount,
					currency: 'USD',
					items: [
						{
							item_id: input.product?.id ?? '',
							item_name: input.product?.name ?? '',
							price: input.totalAmount,
							quantity: 1,
						},
					],
				} as unknown as GA4EventParam,
			},
		],
	}
}
