import 'server-only'
import { isPreviewDeployment } from '@/lib/preview-deployment.mjs'

import {
	normalizeResolveEmail,
	resolveDrovrContacts,
} from './drovr-purchase-resolve'

/** Wire shapes from GET https://api.drovr.sh/openapi.json, /product-events. */
export type ProductFact =
	| {
			_tag: 'PageViewed'
			at: number
			page: 'sales-page' | 'team-pricing'
			pageId: string
	  }
	| { _tag: 'CheckoutStep'; at: number; sessionId: string; step: 'started' }
	| {
			_tag: 'TeamIntent'
			at: number
			intent: 'seats' | 'invoice'
			sourceId: string
	  }

export function productEventsEnabled(env: Record<string, string | undefined>) {
	return (
		env.AIH_DROVR_PRODUCT_EVENTS_ENABLED === 'true' &&
		!isPreviewDeployment(env)
	)
}

// Per-process, bounded refresh protection. drovr also deduplicates durably.
// Reservation lifecycle: absent -> pending -> sent (acknowledged receipt),
// or pending -> absent (failure/off/timeout). Pending also suppresses races.
type PageReservation = { state: 'pending' | 'sent'; expires: number }
const pageViews = new Map<string, PageReservation>()
const HOUR = 3_600_000
function reservePage(
	contactId: string,
	fact: ProductFact,
	now: number,
	owned: Map<string, PageReservation>,
) {
	if (fact._tag !== 'PageViewed') return true
	for (const [key, entry] of pageViews)
		if (entry.expires <= now) pageViews.delete(key)
	const key = JSON.stringify([
		contactId,
		fact.pageId,
		Math.floor(fact.at / HOUR),
	])
	if (pageViews.has(key)) return false
	if (pageViews.size >= 10_000) pageViews.delete(pageViews.keys().next().value!)
	const entry: PageReservation = { state: 'pending', expires: now + HOUR }
	pageViews.set(key, entry)
	owned.set(key, entry)
	return true
}

type Outcome = 'sent' | 'skipped' | 'off' | 'failed' | 'timeout'

/** One 2.8s budget covers identity, resolve_contacts and the entire POST body.
 * The race also contains a dependency that ignores AbortSignal. No PII escapes.
 */
export async function deliverProductEvents(args: {
	email: () => Promise<string | null | undefined>
	facts: readonly ProductFact[]
	config: { baseUrl: string; apiKey: string }
	fetcher?: typeof fetch
	timeoutMs?: number
}): Promise<Outcome> {
	const controller = new AbortController()
	const reservations = new Map<string, PageReservation>()
	let timer: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<Outcome>((resolve) => {
		timer = setTimeout(
			() => {
				controller.abort()
				resolve('timeout')
			},
			Math.min(args.timeoutMs ?? 2800, 2800),
		)
	})
	const fetcher: typeof fetch = (input, init) =>
		(args.fetcher ?? fetch)(input, {
			...init,
			// This whole-operation deadline always precedes the resolver's
			// per-request 2.8s timer. Use it for both requests, without relying
			// on AbortSignal.any (absent from the deployment's TS DOM library).
			signal: controller.signal,
		})
	const deliver = async (): Promise<Outcome> => {
		try {
			if (!args.facts.length || args.facts.length > 100) return 'skipped'
			const email = await args.email()
			if (!email || controller.signal.aborted) return 'skipped'
			const resolutions = await resolveDrovrContacts({
				emails: [email],
				config: args.config,
				fetcher,
				timeoutMs: 2800,
			})
			const contact = resolutions.get(normalizeResolveEmail(email))
			if (contact?.status !== 'resolved' || controller.signal.aborted)
				return 'skipped'
			const events = args.facts
				.filter((fact) =>
					reservePage(contact.contactId, fact, Date.now(), reservations),
				)
				.map((fact) => ({ contactId: contact.contactId, fact }))
			if (!events.length) return 'skipped'
			const response = await fetcher(
				`${args.config.baseUrl.replace(/\/+$/, '')}/product-events`,
				{
					method: 'POST',
					headers: {
						authorization: `Bearer ${args.config.apiKey}`,
						'content-type': 'application/json',
						accept: 'application/json',
					},
					body: JSON.stringify({ events }),
				},
			)
			// All forbidden responses are quiet; never log a provider problem body.
			if (response.status === 403) return 'off'
			if (!response.ok) return 'failed'
			const receipt = await response.json()
			return receipt.scope === 'product-facts' &&
				receipt.tenantId === 'org-aihero' &&
				Array.isArray(receipt.notStored) &&
				receipt.notStored.length === 0 &&
				Number.isInteger(receipt.inserted) &&
				Number.isInteger(receipt.repeats) &&
				receipt.inserted + receipt.repeats === events.length
				? 'sent'
				: 'failed'
		} catch {
			return controller.signal.aborted ? 'timeout' : 'failed'
		}
	}
	let outcome: Outcome = 'failed'
	try {
		outcome = await Promise.race([deliver(), timeout])
		return outcome
	} finally {
		clearTimeout(timer)
		for (const [key, entry] of reservations) {
			// Never release a newer owner's reservation after eviction/retry.
			if (pageViews.get(key) !== entry) continue
			if (outcome === 'sent') entry.state = 'sent'
			else pageViews.delete(key)
		}
	}
}

export function pageViewFact(
	pageId: string,
	at = Date.now(),
): ProductFact | null {
	if (pageId === '/cohorts/software-factories-for-real-engineers-xdy1m')
		return { _tag: 'PageViewed', page: 'sales-page', pageId, at }
	if (pageId === '/for-your-team')
		return { _tag: 'PageViewed', page: 'team-pricing', pageId, at }
	return null
}
