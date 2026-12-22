// ─── Types ───────────────────────────────────────────────────────────────────

export interface GA4EventParam {
	[key: string]: string | number | boolean | undefined
}

export interface GA4Event {
	name: string
	params?: GA4EventParam
}

export interface GA4MeasurementPayload {
	client_id: string
	user_id?: string
	events: GA4Event[]
}

export type GA4SendStatus =
	| 'sent'
	| 'skipped_missing_config'
	| 'skipped_missing_client_id'
	| 'failed'

export interface GA4SendReceipt {
	status: GA4SendStatus
	eventNames: string[]
	eventCount: number
	httpStatus?: number
	reason?: string
}

// ─── Config ──────────────────────────────────────────────────────────────────

const GA4_COLLECT_URL = 'https://www.google-analytics.com/mp/collect'

function getMeasurementId(): string | undefined {
	return process.env.NEXT_PUBLIC_GOOGLE_ANALYTICS?.trim()
}

function getApiSecret(): string | undefined {
	return process.env.GA4_MEASUREMENT_API_SECRET?.trim()
}

// ─── Core ────────────────────────────────────────────────────────────────────

function receipt(
	payload: GA4MeasurementPayload,
	status: GA4SendStatus,
	extra: Pick<GA4SendReceipt, 'httpStatus' | 'reason'> = {},
): GA4SendReceipt {
	return {
		status,
		eventNames: payload.events.map((event) => event.name),
		eventCount: payload.events.length,
		...extra,
	}
}

/**
 * POST to GA4 Measurement Protocol and return a safe receipt.
 * Never throws. Callers can keep user flows non-blocking while still logging
 * whether GA4 accepted, skipped, or failed the attempt.
 *
 * @param payload - GA4 measurement payload with client_id and events
 */
export async function sendGA4Event(
	payload: GA4MeasurementPayload,
): Promise<GA4SendReceipt> {
	const measurementId = getMeasurementId()
	const apiSecret = getApiSecret()

	if (!measurementId || !apiSecret) {
		return receipt(payload, 'skipped_missing_config', {
			reason: 'GA4 Measurement Protocol config missing',
		})
	}

	const url = new URL(GA4_COLLECT_URL)
	url.searchParams.set('measurement_id', measurementId)
	url.searchParams.set('api_secret', apiSecret)

	try {
		const response = await fetch(url.toString(), {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(payload),
		})

		if (!response.ok) {
			return receipt(payload, 'failed', {
				httpStatus: response.status,
				reason: `GA4 Measurement Protocol returned HTTP ${response.status}`,
			})
		}

		return receipt(payload, 'sent', { httpStatus: response.status })
	} catch (error) {
		return receipt(payload, 'failed', {
			reason: error instanceof Error ? error.message : String(error),
		})
	}
}
