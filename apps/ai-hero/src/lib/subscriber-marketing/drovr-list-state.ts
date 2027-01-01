import { z } from 'zod'
import { parseRetryAfterMs } from './drovr-retry-after'

export const DrovrListStateReply = z.object({
	contactId: z.string().nullable(),
	kitSubscriberId: z.string().nullable(),
	tenantId: z.literal('org-aihero'),
	scope: z.literal('all'),
	state: z.enum(['confirmed', 'unconfirmed', 'stopped', 'unknown']),
	forms: z.array(
		z.object({
			formId: z.string(),
			state: z.enum(['confirmed', 'unconfirmed']),
			confirmedAt: z
				.string()
				.datetime({ offset: true })
				.nullish()
				.catch(undefined),
		}),
	),
	stops: z.array(
		z.object({
			createdAt: z.string(),
			reason: z.enum(['bounced', 'complained', 'unsubscribed']),
			scope: z.string(),
		}),
	),
	unknownReason: z.enum(['no-contact', 'no-consent-evidence']).nullable(),
})
export type DrovrListState = z.infer<typeof DrovrListStateReply>

type ListStateIdentity = { contactId: string } | { kitSubscriberId: string }
type ListStateConfig = { baseUrl: string; apiKey: string; fetch?: typeof fetch }

export type DrovrListStateUnavailable =
	| 'unauthorized'
	| 'not-found'
	| 'rate-limited'
	| 'other-4xx'
	| '5xx'
	| 'unexpected-status'
	| 'invalid-body'
	| 'contact-mismatch'
	| 'no-contact'
	| 'timeout'
	| 'transport'
	| 'invalid-config-or-identity'
export type DrovrListStateOutcome =
	| DrovrListState
	| {
			unavailable: DrovrListStateUnavailable
			httpStatus?: number
			retryAt?: number
	  }

export async function readDrovrListState(
	identity: ListStateIdentity,
	config: ListStateConfig | undefined,
	timeoutMs?: number,
): Promise<DrovrListState | null> {
	const result = await readDrovrListStateOutcome(identity, config, timeoutMs)
	return 'unavailable' in result ? null : result
}

export async function readDrovrListStateOutcome(
	identity: ListStateIdentity,
	config: ListStateConfig | undefined,
	timeoutMs = 1500,
): Promise<DrovrListStateOutcome> {
	const entries = Object.entries(identity)
	if (
		!config ||
		entries.length !== 1 ||
		!['contactId', 'kitSubscriberId'].includes(entries[0]![0]) ||
		typeof entries[0]![1] !== 'string' ||
		!entries[0]![1].trim()
	)
		return { unavailable: 'invalid-config-or-identity' }
	const query = new URLSearchParams(entries)
	const controller = new AbortController()
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			(async (): Promise<DrovrListStateOutcome> => {
				const response = await (config.fetch ?? fetch)(
					`${config.baseUrl.replace(/\/$/, '')}/contact-list-state?${query}`,
					{
						method: 'GET',
						headers: {
							authorization: `Bearer ${config.apiKey}`,
							accept: 'application/json',
						},
						signal: controller.signal,
						cache: 'no-store',
					},
				)
				if (!response.ok) {
					const now = Date.now()
					const retryAfter = parseRetryAfterMs(
						response.headers.get('retry-after'),
						now,
					)
					const { status } = response
					const unavailable =
						status === 401
							? 'unauthorized'
							: status === 404
								? 'not-found'
								: status === 429
									? 'rate-limited'
									: status >= 500 && status < 600
										? '5xx'
										: status >= 400 && status < 500
											? 'other-4xx'
											: 'unexpected-status'
					if (retryAfter !== undefined && Number.isFinite(retryAfter))
						return {
							unavailable,
							httpStatus: status,
							retryAt: now + (retryAfter > 0 ? retryAfter : 60_000),
						}
					return { unavailable, httpStatus: status }
				}
				const decoded = DrovrListStateReply.safeParse(
					await response.json().catch(() => undefined),
				)
				if (!decoded.success) return { unavailable: 'invalid-body' }
				const result = decoded.data
				if ('contactId' in identity && result.contactId !== identity.contactId)
					return {
						unavailable:
							result.contactId === null &&
							result.state === 'unknown' &&
							result.unknownReason === 'no-contact'
								? 'no-contact'
								: 'contact-mismatch',
					}
				if (
					'kitSubscriberId' in identity &&
					result.kitSubscriberId !== identity.kitSubscriberId
				)
					return { unavailable: 'contact-mismatch' }
				return result
			})(),
			new Promise<DrovrListStateOutcome>((resolve) => {
				timer = setTimeout(() => {
					resolve({ unavailable: 'timeout' })
					controller.abort()
				}, timeoutMs)
			}),
		])
	} catch {
		return { unavailable: 'transport' }
	} finally {
		clearTimeout(timer)
	}
}
