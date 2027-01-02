import { db } from '@/db'
import { purchases, users } from '@/db/schema'
import { env } from '@/env.mjs'
import { log } from '@/server/logger'
import { eq } from 'drizzle-orm'
import { z } from 'zod'

import { DrizzleCaptureMarketingRepository } from './drizzle-capture-repository'
import { isProductionDeployment } from '@/lib/preview-deployment.mjs'
import {
	normalizeResolveEmail,
	resolveDrovrContacts,
	DrovrResolveUnavailableError,
} from './drovr-purchase-resolve'
import {
	DROVR_AUTHORITY_TENANT_ID,
	drovrApiKeyForTenant,
} from './drovr-shadow-emitter'
import { resolveDrovrApiBaseUrl } from './drovr-unsubscribe-page'

const campaigns = [
	'shadow-newsletter',
	'value-path-skills-course',
	'crash-course-evergreen-offer',
]
const protocol = '2026-07-28'
const reply = z.object({
	jsonrpc: z.literal('2.0'),
	id: z.literal(1),
	result: z.object({
		isError: z.boolean().optional(),
		content: z.array(z.object({ text: z.string() })).optional(),
		resultType: z.literal('complete').optional(),
		structuredContent: z.unknown().optional(),
	}),
})
type Failure =
	| 'missing'
	| 'not-configured'
	| 'forbidden'
	| 'unavailable'
	| 'bad-reply'
	| 'unprotected-conflict'
export type ClaimOutcome =
	| Failure
	| 'denied'
	| 'denied-local-on-conflict'
	| 'earlier-joiner'
export function incomplete(result: ClaimOutcome): result is Failure {
	return (
		result !== 'denied' &&
		result !== 'denied-local-on-conflict' &&
		result !== 'earlier-joiner'
	)
}
type Config = { baseUrl: string; apiKey: string }
type ToolFailure = 'forbidden' | 'unavailable' | 'bad-reply'
function failure(status: number): ToolFailure {
	if (status === 403) return 'forbidden'
	return status === 429 || (status >= 500 && status < 600)
		? 'unavailable'
		: 'bad-reply'
}

async function callTool(
	{ baseUrl, apiKey: key }: Config,
	name: 'get_receipts' | 'set_recipient_rule',
	args: object,
): Promise<{ ok: true; value: unknown } | { ok: false; reason: ToolFailure }> {
	try {
		const response = await fetch(`${baseUrl}/mcp`, {
			method: 'POST',
			redirect: 'error',
			signal: AbortSignal.timeout(10_000),
			headers: {
				accept: 'application/json, text/event-stream',
				authorization: `Bearer ${key}`,
				'content-type': 'application/json',
				'mcp-method': 'tools/call',
				'mcp-name': name,
				'mcp-protocol-version': protocol,
			},
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: {
					_meta: {
						'io.modelcontextprotocol/protocolVersion': protocol,
						'io.modelcontextprotocol/clientCapabilities': {},
					},
					name,
					arguments: args,
				},
			}),
		})
		if (!response.ok) return { ok: false, reason: failure(response.status) }
		const { result } = reply.parse(await response.json())
		const text = result.content?.[0]?.text
		if (result.isError) {
			// Tool refusals travel inside HTTP 200. Never retain the provider's detail.
			const { status } = z
				.object({ status: z.number().int() })
				.parse(JSON.parse(text ?? ''))
			return { ok: false, reason: failure(status) }
		}
		return {
			ok: true,
			value: result.structuredContent ?? JSON.parse(text ?? ''),
		}
	} catch (error) {
		return {
			ok: false,
			reason:
				error instanceof z.ZodError || error instanceof SyntaxError
					? 'bad-reply'
					: 'unavailable',
		}
	}
}

async function readHistory(config: Config, contact: string, claimedAt: Date) {
	// The exclusive bound excludes people who joined exactly an hour before claiming.
	const to = new Date(claimedAt.getTime() - 3_600_000).toISOString()
	const results = await Promise.all(
		campaigns.map(async (journey) => {
			const answer = await callTool(config, 'get_receipts', {
				contact,
				journey,
				to,
				limit: 1,
			})
			if (!answer.ok) return answer.reason
			const history = z
				.object({
					receipts: z.array(
						z.object({
							contactId: z.literal(contact),
							journeyId: z.literal(journey),
						}),
					),
				})
				.safeParse(answer.value)
			if (!history.success) return 'bad-reply' as const
			return history.data.receipts.length > 0
		}),
	)
	const failed = results.find((result) => typeof result !== 'boolean')
	return failed ?? results.includes(true)
}

async function denyRule(config: Config, contactId: string, campaignId: string) {
	const args = {
		tenantId: DROVR_AUTHORITY_TENANT_ID,
		campaignId,
		subject: { _tag: 'Contact', contactId },
		effect: 'deny',
		reason: 'Marketing-restricted seat claim',
	}
	const answer = await callTool(config, 'set_recipient_rule', args)
	if (!answer.ok) return answer.reason
	const saved = z
		.object({
			rule: z.object({
				tenantId: z.literal(args.tenantId),
				campaignId: z.literal(campaignId),
				subject: z.object({
					_tag: z.literal('Contact'),
					contactId: z.literal(contactId),
				}),
				effect: z.literal('deny'),
			}),
		})
		.safeParse(answer.value)
	return saved.success ? ('denied' as const) : ('bad-reply' as const)
}

async function deny(config: Config, contactId: string): Promise<ClaimOutcome> {
	const results = await Promise.all(
		campaigns.map((campaign) => denyRule(config, contactId, campaign)),
	)
	return results.find((result) => result !== 'denied') ?? 'denied'
}

/** Read the current owner again on every attempt, not the original event buyer. */
export async function denyRestrictedClaim(
	purchaseId: string,
): Promise<ClaimOutcome> {
	if (!isProductionDeployment()) return 'not-configured'
	const baseUrl = resolveDrovrApiBaseUrl(env)
	const apiKey = drovrApiKeyForTenant(DROVR_AUTHORITY_TENANT_ID)
	if (!baseUrl || !apiKey) return 'not-configured'
	try {
		return await applyClaim(purchaseId, { baseUrl, apiKey })
	} catch (error) {
		return error instanceof DrovrResolveUnavailableError
			? error.outcome
			: 'unavailable'
	}
}

async function applyClaim(
	purchaseId: string,
	config: Config,
): Promise<ClaimOutcome> {
	const [owner] = await db
		.select({
			userId: users.id,
			email: users.email,
			claimedAt: purchases.createdAt,
		})
		.from(purchases)
		.innerJoin(users, eq(users.id, purchases.userId))
		.where(eq(purchases.id, purchaseId))
		.limit(1)
	if (!owner?.email?.trim()) return 'missing'
	const email = normalizeResolveEmail(owner.email)
	const repository = new DrizzleCaptureMarketingRepository(db)
	const local =
		(await repository.findContactByUserId(owner.userId)) ??
		(await repository.findContactByEmail(email))
	const answer = (await resolveDrovrContacts({ emails: [email], config })).get(
		email,
	)
	if (!answer || (answer.status === 'resolved' && !answer.contactId.trim()))
		return 'bad-reply'
	if (answer.status === 'missing') return 'missing'
	const ids = new Set<string>()
	if (answer.status === 'resolved') ids.add(answer.contactId)
	if (local && !ids.has(local.id)) {
		if (
			(!local.userId || local.userId === owner.userId) &&
			normalizeResolveEmail(local.email ?? '') === email
		) {
			ids.add(local.id)
		} else {
			await log
				.warn('marketing.claim_deny_identity_mismatch', { purchaseId })
				.catch(() => undefined)
		}
	}
	const [primary, secondary] = ids
	if (!primary) return 'unprotected-conflict'
	const history = await readHistory(config, primary, owner.claimedAt)
	if (typeof history !== 'boolean') return history
	if (history) return 'earlier-joiner'
	const result = await deny(config, primary)
	if (result !== 'denied') return result
	if (answer.status === 'conflict') return 'denied-local-on-conflict'
	if (secondary) {
		const second = await deny(config, secondary)
		if (second !== 'denied')
			await log
				.warn('marketing.claim_deny_local_refused', {
					purchaseId,
					reason: second,
				})
				.catch(() => undefined)
	}
	return 'denied'
}
