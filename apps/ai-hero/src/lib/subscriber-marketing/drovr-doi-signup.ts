import { requireLiveEffect } from '@/lib/preview-effects'
import { z } from 'zod'

import {
	captureNormalizedContactEvent,
	type CaptureMarketingRepository,
} from './capture-contact-event'
import { emailEquivalenceKey } from './contact-email-equivalence'
import { CONFIRMATION_TERMINAL_AGE_MS } from './drovr-confirmation-poll-state'
import { parseRetryAfterMs } from './drovr-retry-after'
import { DROVR_AUTHORITY_TENANT_ID } from './drovr-shadow-emitter'
import { normalizeContactEvent } from './normalize-contact-event'
import type { OptInAttribution } from './opt-in-attribution'

/**
 * drovr-owned double opt-in, ai-hero's signup side (#55 S8).
 *
 * With `DROVR_DOI_FORMS` on for a Kit form (for everyone, or for an
 * allowlist of addresses during the canary), a signup is not sent to Kit.
 * ai-hero finds or creates the contact and records the signup with drovr
 * (`POST /signups`), which sends the confirmation email and births the
 * course only once the reader confirms. No Kit subscribe, no
 * `skills-newsletter.subscribed`, no value-path birth here.
 *
 * Off, or without drovr's base URL and tenant key, every signup takes
 * today's Kit path unchanged: the flag is the kill switch, and a
 * half-configured deployment never strands a signup.
 */

/** Kit forms that can run drovr double opt-in, to drovr's registered form id. */
export const DOI_DROVR_FORM_IDS: ReadonlyMap<number, string> = new Map([
	[9376133, 'skills-newsletter'],
	// The older "AI Hero" embed form. Its plain newsletter ask joins the same
	// drovr form; see drovrSignupKitFormId for what stays on Kit.
	[8447166, 'skills-newsletter'],
])

/**
 * Kit forms whose drovr double opt-in takes only the plain newsletter ask.
 * Waitlist and workshop-interest posts carry fields and tags that drovr's
 * signup does not, so they keep Kit's path.
 */
const PLAIN_ASK_ONLY_FORM_IDS: ReadonlySet<number> = new Set([8447166])

function isPlainNewsletterAsk(fields: unknown) {
	if (fields == null) return true
	if (typeof fields !== 'object' || Array.isArray(fields)) return false
	return Object.keys(fields).every((key) => key === 'source')
}

/**
 * The Kit form a signup post subscribes to, when drovr can take it: its
 * `listId`, or Kit's default form (`CONVERTKIT_SIGNUP_FORM`) when it names
 * none, as the Kit provider then does. Undefined keeps today's Kit path:
 * an unmapped form, or a waitlist or interest post to the default form or
 * to a plain-ask-only form.
 */
export function drovrSignupKitFormId(
	body: { listId?: unknown; fields?: unknown },
	defaultFormId: unknown,
): number | undefined {
	const named = body.listId != null && body.listId !== ''
	const kitFormId = Number(named ? body.listId : defaultFormId)
	if (!Number.isInteger(kitFormId) || !DOI_DROVR_FORM_IDS.has(kitFormId))
		return undefined
	if (
		(!named || PLAIN_ASK_ONLY_FORM_IDS.has(kitFormId)) &&
		!isPlainNewsletterAsk(body.fields)
	)
		return undefined
	return kitFormId
}

export type DrovrDoiConfig = {
	/** Per Kit form: everyone, or only these (lowercased) addresses. */
	forms: ReadonlyMap<number, 'everyone' | ReadonlySet<string>>
	baseUrl: string
	apiKey: string
}

/**
 * `DROVR_DOI_FORMS` is a comma list. `9376133` turns the form on for
 * everyone; `9376133:a@example.com|b@example.com` turns it on for those
 * addresses only (the canary). Unknown forms and junk are ignored. Answers
 * undefined (off) when nothing parses or drovr isn't configured.
 */
export function parseDrovrDoiConfig(env: {
	DROVR_DOI_FORMS?: string
	DROVR_API_BASE_URL?: string
	DROVR_SHADOW_INGEST_URL?: string
	DROVR_API_KEY_ORG_AIHERO?: string
}): DrovrDoiConfig | undefined {
	const forms = new Map<number, 'everyone' | ReadonlySet<string>>()
	for (const entry of (env.DROVR_DOI_FORMS ?? '').split(',')) {
		const [formPart, emailPart] = entry.trim().split(':', 2)
		const formId = Number(formPart)
		if (
			!formPart ||
			!Number.isInteger(formId) ||
			!DOI_DROVR_FORM_IDS.has(formId)
		)
			continue
		if (emailPart === undefined) {
			forms.set(formId, 'everyone')
			continue
		}
		const emails = new Set(
			emailPart
				.split('|')
				.map((email) => email.trim().toLowerCase())
				.filter((email) => email.includes('@')),
		)
		if (emails.size > 0 && forms.get(formId) !== 'everyone') {
			forms.set(formId, emails)
		}
	}
	const baseUrl = resolveBaseUrl(env)
	const apiKey = env.DROVR_API_KEY_ORG_AIHERO?.trim()
	if (forms.size === 0 || !baseUrl || !apiKey) return undefined
	return { forms, baseUrl, apiKey }
}

function resolveBaseUrl(env: {
	DROVR_API_BASE_URL?: string
	DROVR_SHADOW_INGEST_URL?: string
}) {
	const explicit = env.DROVR_API_BASE_URL?.trim()
	if (explicit) return explicit.replace(/\/+$/, '')
	const ingest = env.DROVR_SHADOW_INGEST_URL?.trim()
	if (!ingest) return undefined
	try {
		return new URL(ingest).origin
	} catch {
		return undefined
	}
}

/**
 * Where to deliver a signup already taken on the drovr path: drovr's base
 * URL and tenant key, independent of DROVR_DOI_FORMS. Turning the flag off
 * stops new double opt-in intake; it must not strand signups already queued.
 */
export function parseDrovrSignupDeliveryConfig(env: {
	DROVR_API_BASE_URL?: string
	DROVR_SHADOW_INGEST_URL?: string
	DROVR_API_KEY_ORG_AIHERO?: string
}): { baseUrl: string; apiKey: string } | undefined {
	const baseUrl = resolveBaseUrl(env)
	const apiKey = env.DROVR_API_KEY_ORG_AIHERO?.trim()
	return baseUrl && apiKey ? { baseUrl, apiKey } : undefined
}

/** Whether this signup takes drovr's double opt-in instead of Kit's form. */
export function doiAppliesTo(
	config: DrovrDoiConfig | undefined,
	kitFormId: number,
	email: string,
): boolean {
	const rule = config?.forms.get(kitFormId)
	if (!rule) return false
	return rule === 'everyone' || rule.has(email.trim().toLowerCase())
}

export class DoiSignupContactAmbiguousError extends Error {
	constructor() {
		super('More than one contact shares this address')
		this.name = 'DoiSignupContactAmbiguousError'
	}
}

export type DoiSignupContactCandidate = {
	id: string
	userId: string | null
	createdAt: string
}

export type DoiSignupContactResolution = {
	candidateCount: number
	rule: 'single-user' | 'oldest-created-at-then-id'
}

/** Select without mutating the candidates or depending on query order. */
export function chooseDoiSignupContact(
	candidates: readonly DoiSignupContactCandidate[],
): { contactId: string; rule: DoiSignupContactResolution['rule'] } {
	const withUser = candidates.filter((candidate) => candidate.userId !== null)
	if (withUser.length === 1) {
		return { contactId: withUser[0]!.id, rule: 'single-user' }
	}
	if (
		candidates.length === 0 ||
		candidates.some(
			(candidate) =>
				!candidate.id || !Number.isFinite(Date.parse(candidate.createdAt)),
		)
	) {
		throw new DoiSignupContactAmbiguousError()
	}
	const ordered = [...candidates].sort((a, b) => {
		const byDate = Date.parse(a.createdAt) - Date.parse(b.createdAt)
		return byDate || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
	})
	return { contactId: ordered[0]!.id, rule: 'oldest-created-at-then-id' }
}

/**
 * Find or create the signup's contact without Kit. The address's canonical
 * email key names an `ai-hero` identity (`doi-email:<key>`), so a repeat
 * signup resolves to the same contact. The first time, a contact that
 * already has this address (under a Kit identity) is reused, never
 * duplicated. Multiple matches prefer the sole linked user, otherwise
 * the oldest contact (then id). The capture
 * writes a `skills-newsletter.doi-requested` event and the contact state,
 * and drovr's shadow emitter maps that event to nothing: no value-path
 * birth before confirmation.
 */
export async function resolveDoiSignupContact(args: {
	repository: CaptureMarketingRepository
	findContactsByEmailKey: (
		emailKey: string,
	) => Promise<DoiSignupContactCandidate[]>
	onAmbiguousResolved: (resolution: DoiSignupContactResolution) => Promise<void>
	email: string
	name?: string
	drovrFormId: string
	optInAttribution?: OptInAttribution
	now: string
}): Promise<{ contactId: string; lateRepeat: boolean }> {
	const emailKey = emailEquivalenceKey(args.email)
	const externalId = `doi-email:${emailKey}`
	const linked = await args.repository.findProviderIdentity(
		'ai-hero',
		externalId,
	)
	if (!linked) {
		const existing = await args.findContactsByEmailKey(emailKey)
		const chosen =
			existing.length > 0 ? chooseDoiSignupContact(existing) : undefined
		if (existing.length > 1 && chosen) {
			await args.onAmbiguousResolved({
				candidateCount: existing.length,
				rule: chosen.rule,
			})
		}
		const contactId = chosen?.contactId
		if (contactId) {
			try {
				await args.repository.createProviderIdentity({
					contactId,
					provider: 'ai-hero',
					externalId,
					evidence: {
						providerIdentity: { provider: 'ai-hero', externalId },
						source: 'ai-hero',
						strength: 'medium',
					},
					createdAt: args.now,
					updatedAt: args.now,
				})
			} catch (cause) {
				// A concurrent signup linked it first; that link stands.
				if (
					!(await args.repository.findProviderIdentity('ai-hero', externalId))
				)
					throw cause
			}
		}
	}
	const capture = await captureNormalizedContactEvent({
		repository: args.repository,
		event: normalizeContactEvent({
			provider: 'ai-hero',
			providerEventId: `doi-request:${args.drovrFormId}:${externalId}`,
			eventType: DOI_REQUESTED_EVENT_TYPE,
			occurredAt: args.now,
			email: args.email,
			name: args.name,
			externalId,
			message: `Double opt-in signup for ${args.drovrFormId}`,
			privacyLevel: 'internal',
			optInAttribution: args.optInAttribution
				? { ...args.optInAttribution, subscribedAt: args.now }
				: undefined,
		}),
		now: args.now,
	})
	return {
		contactId: capture.contact.id,
		lateRepeat:
			capture.idempotentNoop &&
			capture.contactEvent.contactId === capture.contact.id &&
			Date.parse(args.now) - Date.parse(capture.contactEvent.occurredAt) >
				CONFIRMATION_TERMINAL_AGE_MS,
	}
}

export const DOI_REQUESTED_EVENT_TYPE = 'skills-newsletter.doi-requested'

export type DrovrSignupRequest = {
	tenantId: typeof DROVR_AUTHORITY_TENANT_ID
	contactId: string
	formId: string
	occurredAt: string
	submissionId: string
	source: { page: string; referrer?: string; formVersion?: string }
}

export function buildDrovrSignupRequest(args: {
	contactId: string
	drovrFormId: string
	occurredAt: string
	submissionId: string
	page: string
	referrer?: string
}): DrovrSignupRequest {
	return {
		tenantId: DROVR_AUTHORITY_TENANT_ID,
		contactId: args.contactId,
		formId: args.drovrFormId,
		occurredAt: args.occurredAt,
		submissionId: args.submissionId,
		source: {
			page: args.page,
			...(args.referrer ? { referrer: args.referrer } : {}),
		},
	}
}

const SignupReply = z.object({
	status: z.enum(['awaiting-confirmation', 'already-confirmed', 'suppressed']),
})
export type DrovrSignupStatus = z.infer<typeof SignupReply>['status']

/** drovr could not take the signup now; the caller's durable delivery retries. */
export class DrovrSignupRetryableError extends Error {
	readonly httpStatus?: number
	/** drovr's Retry-After, in milliseconds. */
	readonly retryAfterMs?: number
	constructor(detail: string, httpStatus?: number, retryAfterMs?: number) {
		super(`drovr signup not recorded yet: ${detail}`)
		this.name = 'DrovrSignupRetryableError'
		this.httpStatus = httpStatus
		this.retryAfterMs = retryAfterMs
	}
}

/** drovr refused the signup for good (a 4xx); retrying cannot help. */
export class DrovrSignupRefusedError extends Error {
	readonly httpStatus: number
	readonly problemType?: string
	constructor(httpStatus: number, slug?: string) {
		super(`drovr refused the signup: ${httpStatus}${slug ? ` ${slug}` : ''}`)
		this.name = 'DrovrSignupRefusedError'
		this.problemType = slug
		this.httpStatus = httpStatus
	}
}

type Fetcher = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>

/**
 * `POST {drovr}/signups`, parsed at the boundary. Idempotent per tenant,
 * contact and form; the same submissionId replayed is a no-op, a new one is
 * a resend request that drovr rate-limits. 408/429/5xx and network failures
 * throw DrovrSignupRetryableError; any other 4xx throws
 * DrovrSignupRefusedError.
 */
export async function postDrovrSignup(
	request: DrovrSignupRequest,
	config: {
		baseUrl: string
		apiKey: string
		fetch?: Fetcher
		timeoutMs?: number
	},
): Promise<DrovrSignupStatus> {
	requireLiveEffect('email')
	// One deadline covers ownership replay, the signup, and its response body.
	const controller = new AbortController()
	let timer: ReturnType<typeof setTimeout> | undefined
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			reject(new DrovrSignupRetryableError('timed out'))
			controller.abort()
		}, config.timeoutMs ?? 10_000)
	})
	try {
		// Signup can birth the directory without a preceding contact.created.
		try {
			const replay = import('./contact-ownership-replay-live').then(
				({ replayLiveContactOwnership }) =>
					replayLiveContactOwnership(
						request.contactId,
						{
							ingestUrl: `${config.baseUrl}/events`,
							apiKey: config.apiKey,
							fetcher: config.fetch,
							signal: controller.signal,
						},
						Date.now(),
					),
			)
			await Promise.race([replay, deadline])
		} catch (error) {
			if (error instanceof DrovrSignupRetryableError) throw error
			throw new DrovrSignupRetryableError(
				'contact ownership replay failed before signup',
			)
		}
		let response: Response
		try {
			response = await Promise.race([
				(config.fetch ?? fetch)(`${config.baseUrl}/signups`, {
					method: 'POST',
					headers: {
						authorization: `Bearer ${config.apiKey}`,
						'content-type': 'application/json',
						accept: 'application/json',
					},
					body: JSON.stringify(request),
					signal: controller.signal,
				}),
				deadline,
			])
		} catch (error) {
			if (error instanceof DrovrSignupRetryableError) throw error
			throw new DrovrSignupRetryableError(
				error instanceof Error ? error.name : 'unreachable',
			)
		}
		if (
			response.status === 408 ||
			response.status === 429 ||
			response.status >= 500
		) {
			throw new DrovrSignupRetryableError(
				`HTTP ${response.status}`,
				response.status,
				parseRetryAfterMs(response.headers?.get?.('retry-after'), Date.now()),
			)
		}
		const body: unknown = await Promise.race([
			response.json().catch(() => undefined),
			deadline,
		])
		if (response.status !== 200) {
			const slug = z.object({ type: z.string() }).safeParse(body)
			throw new DrovrSignupRefusedError(
				response.status,
				slug.success ? slug.data.type : undefined,
			)
		}
		const reply = SignupReply.safeParse(body)
		if (!reply.success) {
			throw new DrovrSignupRetryableError('unreadable reply', response.status)
		}
		return reply.data.status
	} finally {
		clearTimeout(timer)
	}
}
