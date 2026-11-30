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
			confirmedAt: z.string().datetime({ offset: true }).nullish().catch(undefined),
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

/** Existing callers treat refusals, bad bodies and timeouts as unknown. */
export async function readDrovrListState(
	identity: ListStateIdentity,
	config: ListStateConfig | undefined,
): Promise<DrovrListState | null> {
	const result = await readDrovrListStateOutcome(identity, config)
	return result && !('retryAt' in result) ? result : null
}

/** The batch reader also needs a refusal's deadline to stop issuing reads. */
export async function readDrovrListStateOutcome(
	identity: ListStateIdentity,
	config: ListStateConfig | undefined,
): Promise<DrovrListState | { retryAt: number } | null> {
	if (!config) return null
	const entries = Object.entries(identity)
	if (
		entries.length !== 1 ||
		!['contactId', 'kitSubscriberId'].includes(entries[0]![0]) ||
		typeof entries[0]![1] !== 'string' ||
		!entries[0]![1].trim()
	)
		return null
	const query = new URLSearchParams(entries)
	const controller = new AbortController()
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			(async () => {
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
					const retryAfter = parseRetryAfterMs(response.headers.get('retry-after'), now)
					if (retryAfter !== undefined && Number.isFinite(retryAfter))
						return { retryAt: now + retryAfter }
					// Shed the rest of this batch even without a usable header.
					if (response.status === 429 || response.status === 503)
						return { retryAt: now + 15 * 60_000 }
					return null
				}
				const result = DrovrListStateReply.parse(await response.json())
				if ('contactId' in identity && result.contactId !== identity.contactId)
					return null
				if (
					'kitSubscriberId' in identity &&
					result.kitSubscriberId !== identity.kitSubscriberId
				)
					return null
				return result
			})(),
			new Promise<null>((resolve) => {
				timer = setTimeout(() => {
					controller.abort()
					resolve(null)
				}, 1500)
			}),
		])
	} catch {
		return null
	} finally {
		clearTimeout(timer)
	}
}
