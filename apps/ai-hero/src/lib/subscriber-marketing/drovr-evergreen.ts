import { z } from 'zod'

import {
	SHADOW_NEWSLETTER_BACKFILL_KIT_TAG,
	SHADOW_NEWSLETTER_KIT_SEQUENCE,
} from './skills-newsletter-path-entry'

/**
 * The evergreen bridge and pitch on drovr: what ai-hero executes for the
 * `crash-course-evergreen-offer` journey once Joel enables it.
 *
 * Every message slot is one Kit sequence holding exactly one published
 * email; delivery is "add the subscriber to that sequence", the same
 * mechanism the skills course uses. The table below pins drovr's message
 * ids to the Kit sequences created for them (Kit names them with the
 * same ids). The rollout refuses to arm until a Kit readback shows all
 * eight sequences active with one email each, so an empty or draft
 * sequence can never be "sent".
 */

import { requireLiveEffect } from '@/lib/preview-effects'

export const SEND_EVERGREEN_EMAIL_INTENT_TYPE = 'send-evergreen-email' as const
export const SUBSCRIBE_EVERGREEN_LIST_INTENT_TYPE =
	'subscribe-evergreen-list' as const

/**
 * The lists drovr's evergreen journey hands a contact to. The shadow
 * newsletter is the general list every skills signup already joins at entry;
 * the journey's handoff (after purchase, or once the pitch window closes)
 * re-adds and Kit answers already-added, so the fold completes either way.
 */
export const EVERGREEN_LIST_SEQUENCES = {
	'shadow-newsletter': {
		sequenceId: Number(SHADOW_NEWSLETTER_KIT_SEQUENCE),
		// The sequence is held by the operator today; the legacy entry path
		// tags for backfill when Kit refuses the add, and the handoff does the
		// same so the journey still closes on a real receipt.
		backfillTagId: Number(SHADOW_NEWSLETTER_BACKFILL_KIT_TAG),
	},
} as const
export type EvergreenListId = keyof typeof EVERGREEN_LIST_SEQUENCES
export const EvergreenListPayload = z.object({
	list: z.enum(['shadow-newsletter']),
})
export const evergreenSequenceForList = (
	list: string,
):
	| { list: EvergreenListId; sequenceId: number; backfillTagId: number }
	| undefined =>
	list in EVERGREEN_LIST_SEQUENCES
		? {
				list: list as EvergreenListId,
				...EVERGREEN_LIST_SEQUENCES[list as EvergreenListId],
			}
		: undefined

export type EvergreenSlot =
	| 'B1'
	| 'B2'
	| 'B3'
	| 'P1'
	| 'P2'
	| 'P3'
	| 'P4'
	| 'P5'

export type EvergreenKitSequence = {
	readonly slot: EvergreenSlot
	readonly messageId: string
	readonly sequenceId: number
}

/** Kit "AIH Crash Course Evergreen V3 <slot> <messageId>" sequences. */
export const EVERGREEN_KIT_SEQUENCES: readonly EvergreenKitSequence[] = [
	{ slot: 'B1', messageId: 'bridge_can_engineer_v1', sequenceId: 2887679 },
	{ slot: 'B2', messageId: 'bridge_real_codebase_v1', sequenceId: 2887680 },
	{ slot: 'B3', messageId: 'bridge_keep_skills_v1', sequenceId: 2887681 },
	{
		slot: 'P1',
		messageId: 'pitch_open_product_origin_v1',
		sequenceId: 2887682,
	},
	{
		slot: 'P2',
		messageId: 'pitch_watch_feature_build_v1',
		sequenceId: 2887683,
	},
	{ slot: 'P3', messageId: 'pitch_self_paced_faq_v1', sequenceId: 2887684 },
	{ slot: 'P4', messageId: 'pitch_proof_last_day_v1', sequenceId: 2887685 },
	{ slot: 'P5', messageId: 'pitch_final_notice_v1', sequenceId: 2887686 },
]

export function evergreenSequenceForMessage(
	messageId: string,
): EvergreenKitSequence | undefined {
	return EVERGREEN_KIT_SEQUENCES.find((entry) => entry.messageId === messageId)
}

export type DrovrEvergreenConfig = {
	readonly enabled: boolean
	/** Why it is off, for receipts; empty when enabled. */
	readonly reason?: string
}

/**
 * Off unless explicitly enabled AND drovr is reachable for the authority
 * tenant, for the same reason the ownership rollout is: accepting an
 * intent ai-hero cannot complete back to drovr strands the actor.
 */
export function parseDrovrEvergreenConfig(
	env: Readonly<Record<string, string | number | undefined>>,
): DrovrEvergreenConfig {
	const flag = String(env.AIH_DROVR_EVERGREEN_ENABLED ?? '')
		.trim()
		.toLowerCase()
	if (flag !== 'true' && flag !== '1') {
		return { enabled: false, reason: 'AIH_DROVR_EVERGREEN_ENABLED is not set' }
	}
	const present = (value: string | number | undefined) =>
		String(value ?? '').trim().length > 0
	if (
		!present(env.DROVR_SHADOW_INGEST_URL) ||
		!present(env.DROVR_API_KEY_ORG_AIHERO)
	) {
		return {
			enabled: false,
			reason: 'drovr ingest URL or authority tenant key is missing',
		}
	}
	return { enabled: true }
}

const sequenceReadback = z.object({
	sequence: z.object({
		id: z.number(),
		name: z.string(),
		active: z.boolean(),
		hold: z.boolean(),
		repeat: z.boolean(),
		email_count: z.number(),
	}),
})

// Kit lists a sequence's emails under `emails` (verified against the live
// account on 2026-09-17), not `emails`.
const sequenceEmailsReadback = z.object({
	emails: z.array(z.object({ id: z.number(), published: z.boolean() })),
})

export type EvergreenReadback = {
	readonly ready: boolean
	readonly problems: readonly string[]
	readonly checkedAt: string
}

/**
 * GET-only proof that each slot's sequence can deliver: active, not on
 * hold, not repeating, exactly one email and that email published. A
 * sequence with zero emails is the state Kit leaves a freshly created
 * sequence in, and a draft email counts toward `email_count` but never
 * sends; adding a subscriber to either would "send" nothing and the
 * journey would move on.
 */
export async function readbackEvergreenSequences(options: {
	apiKey: string | undefined
	fetch: typeof fetch
	now?: () => string
	timeoutMs?: number
}): Promise<EvergreenReadback> {
	const checkedAt = (options.now ?? (() => new Date().toISOString()))()
	const apiKey = options.apiKey?.trim()
	if (!apiKey) {
		return {
			ready: false,
			problems: ['Kit v4 API key is not configured'],
			checkedAt,
		}
	}
	const problems: string[] = []
	const get = async (path: string) => {
		const controller = new AbortController()
		const timer = setTimeout(
			() => controller.abort(),
			options.timeoutMs ?? 10_000,
		)
		try {
			return await options.fetch(`https://api.kit.com/v4${path}`, {
				headers: { 'X-Kit-Api-Key': apiKey },
				signal: controller.signal,
			})
		} finally {
			clearTimeout(timer)
		}
	}
	for (const entry of EVERGREEN_KIT_SEQUENCES) {
		try {
			const response = await get(`/sequences/${entry.sequenceId}`)
			if (response.status !== 200) {
				problems.push(`${entry.slot}: Kit answered ${response.status}`)
				continue
			}
			const parsed = sequenceReadback.safeParse(await response.json())
			if (!parsed.success) {
				problems.push(`${entry.slot}: unreadable sequence readback`)
				continue
			}
			const s = parsed.data.sequence
			if (s.id !== entry.sequenceId) {
				problems.push(`${entry.slot}: readback is for sequence ${s.id}`)
			}
			if (!s.name.includes(entry.messageId)) {
				problems.push(`${entry.slot}: sequence name lacks ${entry.messageId}`)
			}
			if (!s.active) problems.push(`${entry.slot}: sequence is not active`)
			if (s.hold) problems.push(`${entry.slot}: sequence is on hold`)
			if (s.repeat) problems.push(`${entry.slot}: sequence repeats`)
			if (s.email_count !== 1) {
				problems.push(`${entry.slot}: ${s.email_count} emails, expected 1`)
				continue
			}
			// email_count counts drafts too; only a published email sends.
			const emailsResponse = await get(`/sequences/${entry.sequenceId}/emails`)
			if (emailsResponse.status !== 200) {
				problems.push(
					`${entry.slot}: Kit answered ${emailsResponse.status} for emails`,
				)
				continue
			}
			const emails = sequenceEmailsReadback.safeParse(
				await emailsResponse.json(),
			)
			if (!emails.success) {
				problems.push(`${entry.slot}: unreadable sequence emails readback`)
				continue
			}
			const published = emails.data.emails.filter((e) => e.published)
			if (emails.data.emails.length !== 1 || published.length !== 1) {
				problems.push(
					`${entry.slot}: ${published.length} published of ${emails.data.emails.length} emails, expected 1 of 1`,
				)
			}
		} catch (error) {
			problems.push(
				`${entry.slot}: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
	}
	return { ready: problems.length === 0, problems, checkedAt }
}

export class KitV4Error extends Error {
	readonly status: number
	readonly retryAfter?: string
	constructor(status: number, detail: string, retryAfter?: string) {
		super(`kit v4 answered ${status}: ${detail}`)
		this.name = 'KitV4Error'
		this.status = status
		this.retryAfter = retryAfter
	}
}

export type KitSequenceAddOutcome = 'added' | 'already-added'

/**
 * Add a subscriber to a Kit sequence by email, on the same v4 credential
 * the readback proves the account with. 201 means added, 200 means Kit
 * already had them in it. Because the readback refuses repeatable
 * sequences, adding twice never sends twice: Kit delivers a
 * non-repeatable sequence to a subscriber once, however many times they
 * are added. That is what makes a retry after a lost DB write safe.
 */
export async function addSubscriberToKitSequence(options: {
	apiKey: string | undefined
	fetch: typeof fetch
	sequenceId: string | number
	email: string
	timeoutMs?: number
	/** Only the explicitly opted-in newsletter transport recognizes refusal
	 * at headers. Other callers retain their existing body/error semantics. */
	newsletter429?: boolean
}): Promise<KitSequenceAddOutcome> {
	requireLiveEffect('Kit')
	const apiKey = options.apiKey?.trim()
	if (!apiKey) throw new Error('Kit v4 API key is not configured')
	const controller = new AbortController()
	const timer = setTimeout(
		() => controller.abort(),
		options.timeoutMs ?? 10_000,
	)
	try {
		const response = await options.fetch(
			`https://api.kit.com/v4/sequences/${options.sequenceId}/subscribers`,
			{
				method: 'POST',
				headers: {
					'X-Kit-Api-Key': apiKey,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ email_address: options.email }),
				signal: controller.signal,
			},
		)
		if (response.status === 201) return 'added'
		if (response.status === 200) return 'already-added'
		if (options.newsletter429 && response.status === 429) {
			const refusal = new KitV4Error(
				429, 'newsletter enrollment refused',
				response.headers.get('retry-after') ?? undefined,
			)
			// Do not consume the error body, which can fail and erase known429.
			// Best-effort resource release cannot alter the refusal classification.
			try {
				void response.body?.cancel().catch(() => undefined)
			} catch {
				// Even a synchronous cleanup failure cannot erase known headers.
			}
			throw refusal
		}
		throw new KitV4Error(response.status, (await response.text()).slice(0, 200))
	} finally {
		clearTimeout(timer)
	}
}

/**
 * Write custom field values on a Kit subscriber (v4 `PUT /v4/subscribers/{id}`),
 * keyed by field key. Used by the coupon arm to publish the offer values the
 * pitch emails render through Liquid. Same key as the readback and the send.
 */
export async function updateKitSubscriberFields(options: {
	apiKey: string | undefined
	fetch: typeof fetch
	subscriberId: string | number
	/** Kit's v4 update requires `email_address` in the body; the drain
	 * supplies the contact's current address so the row is never a 422. */
	email: string
	fields: Record<string, string>
	timeoutMs?: number
}): Promise<void> {
	requireLiveEffect('Kit')
	const apiKey = options.apiKey?.trim()
	if (!apiKey) throw new Error('Kit v4 API key is not configured')
	const controller = new AbortController()
	const timer = setTimeout(
		() => controller.abort(),
		options.timeoutMs ?? 10_000,
	)
	try {
		const response = await options.fetch(
			`https://api.kit.com/v4/subscribers/${options.subscriberId}`,
			{
				method: 'PUT',
				headers: {
					'X-Kit-Api-Key': apiKey,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({
					email_address: options.email,
					fields: options.fields,
				}),
				signal: controller.signal,
			},
		)
		if (response.status !== 200) {
			throw new KitV4Error(
				response.status,
				(await response.text()).slice(0, 200),
			)
		}
	} finally {
		clearTimeout(timer)
	}
}

/**
 * The handoff lists' readback: active and not repeatable. Every skills signup
 * already joined the newsletter at entry, so the handoff's add must answer
 * already-added and nothing more; a repeatable sequence would re-enroll and
 * replay it. Hold is the operator's sending choice, not a membership one:
 * a held sequence refuses new adds and the handoff falls back to the backfill
 * tag, exactly as the entry path does. Many emails, so the one-published-email
 * rule does not apply.
 */
export async function readbackEvergreenListSequences(options: {
	apiKey: string | undefined
	fetch: typeof fetch
	now?: () => string
	timeoutMs?: number
}): Promise<EvergreenReadback> {
	const checkedAt = (options.now ?? (() => new Date().toISOString()))()
	const apiKey = options.apiKey?.trim()
	if (!apiKey) {
		return {
			ready: false,
			problems: ['Kit v4 API key is not configured'],
			checkedAt,
		}
	}
	const problems: string[] = []
	for (const [list, entry] of Object.entries(EVERGREEN_LIST_SEQUENCES)) {
		const controller = new AbortController()
		const timer = setTimeout(
			() => controller.abort(),
			options.timeoutMs ?? 10_000,
		)
		try {
			const response = await options.fetch(
				`https://api.kit.com/v4/sequences/${entry.sequenceId}`,
				{ headers: { 'X-Kit-Api-Key': apiKey }, signal: controller.signal },
			)
			if (response.status !== 200) {
				problems.push(`${list}: Kit answered ${response.status}`)
				continue
			}
			const parsed = sequenceReadback.safeParse(await response.json())
			if (!parsed.success) {
				problems.push(`${list}: unreadable sequence readback`)
				continue
			}
			const s = parsed.data.sequence
			if (s.id !== entry.sequenceId) {
				problems.push(`${list}: readback is for sequence ${s.id}`)
			}
			if (!s.active) problems.push(`${list}: sequence is not active`)
			if (s.repeat) {
				problems.push(`${list}: sequence repeats, a re-add would replay it`)
			}
		} catch (error) {
			problems.push(
				`${list}: ${error instanceof Error ? error.message : String(error)}`,
			)
		} finally {
			clearTimeout(timer)
		}
	}
	return { ready: problems.length === 0, problems, checkedAt }
}

export async function addSubscriberToKitTag(options: {
	apiKey: string | undefined
	fetch: typeof fetch
	tagId: string | number
	email: string
	timeoutMs?: number
}): Promise<'added' | 'already-added'> {
	requireLiveEffect('Kit')
	const apiKey = options.apiKey?.trim()
	if (!apiKey) throw new Error('Kit v4 API key is not configured')
	const controller = new AbortController()
	const timer = setTimeout(
		() => controller.abort(),
		options.timeoutMs ?? 10_000,
	)
	try {
		const response = await options.fetch(
			`https://api.kit.com/v4/tags/${options.tagId}/subscribers`,
			{
				method: 'POST',
				headers: {
					'X-Kit-Api-Key': apiKey,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ email_address: options.email }),
				signal: controller.signal,
			},
		)
		if (response.status === 201) return 'added'
		if (response.status === 200) return 'already-added'
		throw new KitV4Error(response.status, (await response.text()).slice(0, 200))
	} finally {
		clearTimeout(timer)
	}
}

/**
 * The handoff add. A held or inactive sequence answers 4xx to a new add (the
 * entry path sees the same); the contact is then tagged for backfill so the
 * handoff still completes on a provider receipt. 429 and 5xx stay retryable.
 */
export async function subscribeToEvergreenList(options: {
	apiKey: string | undefined
	fetch: typeof fetch
	sequenceId: string | number
	backfillTagId: string | number
	email: string
}): Promise<'added' | 'already-added' | 'backfilled'> {
	try {
		return await addSubscriberToKitSequence(options)
	} catch (error) {
		if (
			error instanceof KitV4Error &&
			(error.status === 400 || error.status === 422)
		) {
			await addSubscriberToKitTag({
				apiKey: options.apiKey,
				fetch: options.fetch,
				tagId: options.backfillTagId,
				email: options.email,
			})
			return 'backfilled'
		}
		throw error
	}
}
