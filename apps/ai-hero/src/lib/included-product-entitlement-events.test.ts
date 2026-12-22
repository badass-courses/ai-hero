import { describe, expect, it } from 'vitest'

import {
	drovrEntitlementEventsFor,
	entitlementEventsEnabled,
	includedEntitlementFacts,
	recordIncludedProductEntitlementEvents,
	type EntitlementEventPorts,
} from './included-product-entitlement-events'
import { fanOutOwnedEvents } from './subscriber-marketing/drovr-ownership'
import {
	DROVR_AUTHORITY_TENANT_ID,
	DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
	DROVR_EVERGREEN_OFFER_JOURNEY_ID,
	mapDrovrShadowFact,
} from './subscriber-marketing/drovr-shadow-emitter'
import {
	buildEntitlementRecordedEvent,
	type EntitlementRecordedSource,
} from './subscriber-marketing/lifecycle-contact-events'

/**
 * A copy of drovr's wire contract (packages/ownership/src/events.ts in
 * drovr #3411), not an import: both payloads are JSON objects of non-empty
 * strings; granted needs entitlementId and productId and may carry
 * viaProductId and bundlePolicy; revoked needs entitlementId. drovr ignores
 * other keys, so this also refuses them: money must never ride along.
 */
const DROVR_PAYLOAD_FIXTURE = {
	'entitlement.granted': {
		required: ['entitlementId', 'productId'],
		optional: ['viaProductId', 'bundlePolicy'],
	},
	'entitlement.revoked': { required: ['entitlementId'], optional: [] },
} as const

function decodeLikeDrovr(
	type: keyof typeof DROVR_PAYLOAD_FIXTURE,
	wire: string,
): Record<string, string> | undefined {
	const value: unknown = JSON.parse(wire)
	if (!value || typeof value !== 'object' || Array.isArray(value)) return
	const shape = DROVR_PAYLOAD_FIXTURE[type]
	const allowed: readonly string[] = [...shape.required, ...shape.optional]
	const entries = Object.entries(value as Record<string, unknown>)
	if (entries.some(([key]) => !allowed.includes(key))) return
	if (entries.some(([, field]) => typeof field !== 'string' || field === ''))
		return
	if (shape.required.some((key) => !(key in value))) return
	return value as Record<string, string>
}

const source = (
	overrides: Partial<EntitlementRecordedSource> = {},
): EntitlementRecordedSource => ({
	change: 'granted',
	entitlementId: 'c5_cc_synthetic',
	userId: 'user-1',
	email: 'holder@example.test',
	productId: 'product-ma254',
	viaProductId: 'product-s00zs',
	bundlePolicy: 'c5-includes-crash-course-v1',
	occurredAt: '2026-11-01T00:00:00.000Z',
	...overrides,
})

const wireEvents = (row: EntitlementRecordedSource, contactId = 'contact-1') => {
	const normalized = buildEntitlementRecordedEvent(row, {
		userId: row.userId,
		source: 'ai-hero',
		strength: 'strong',
	})
	return mapDrovrShadowFact({
		kind: 'contact-event',
		event: {
			...normalized,
			id: 'contact-event-1',
			contactId,
			providerIdentityId: 'identity-1',
			createdAt: row.occurredAt,
		},
	})
}

describe('entitlement events on the wire', () => {
	it('entitlement.granted decodes against the drovr payload shape', () => {
		const directory = wireEvents(source()).find(
			(event) => event.journeyId === DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
		)!
		expect(directory).toMatchObject({
			tenantId: DROVR_AUTHORITY_TENANT_ID,
			contactId: 'contact-1',
			type: 'entitlement.granted',
			idempotencyKey: 'aihero:ai-hero:entitlement.granted:c5_cc_synthetic',
		})
		expect(
			decodeLikeDrovr('entitlement.granted', JSON.stringify(directory.payload)),
		).toEqual({
			entitlementId: 'c5_cc_synthetic',
			productId: 'product-ma254',
			viaProductId: 'product-s00zs',
			bundlePolicy: 'c5-includes-crash-course-v1',
		})
	})

	it('entitlement.revoked decodes against the drovr payload shape, under its own key', () => {
		const directory = wireEvents(source({ change: 'revoked' })).find(
			(event) => event.journeyId === DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
		)!
		expect(directory.type).toBe('entitlement.revoked')
		expect(directory.idempotencyKey).toBe(
			'aihero:ai-hero:entitlement.revoked:c5_cc_synthetic',
		)
		expect(
			decodeLikeDrovr('entitlement.revoked', JSON.stringify(directory.payload)),
		).toEqual({ entitlementId: 'c5_cc_synthetic' })
	})

	it('reaches an owned evergreen pitch actor, as a purchase does', () => {
		const delivered = fanOutOwnedEvents(
			wireEvents(source()),
			new Set(['contact-1']),
			new Set(),
		).filter((event) => event.tenantId === DROVR_AUTHORITY_TENANT_ID)
		expect(
			delivered.map((event) => [event.journeyId, event.idempotencyKey]),
		).toEqual([
			[
				DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
				'aihero:ai-hero:entitlement.granted:c5_cc_synthetic',
			],
			[
				DROVR_EVERGREEN_OFFER_JOURNEY_ID,
				'owner:aihero:ai-hero:entitlement.granted:c5_cc_synthetic',
			],
		])
	})

	it('posts an uncontacted holder under the mirror key, to the authority only', async () => {
		const posted = await drovrEntitlementEventsFor(source(), 'drovr-contact-9')
		expect(
			posted.map((event) => [
				event.tenantId,
				event.contactId,
				event.idempotencyKey,
			]),
		).toEqual([
			[
				DROVR_AUTHORITY_TENANT_ID,
				'drovr-contact-9',
				'aihero:ai-hero:entitlement.granted:c5_cc_synthetic',
			],
		])
	})

	it('drops a stored event whose payload is unreadable instead of posting a guess', () => {
		const normalized = buildEntitlementRecordedEvent(source(), {
			source: 'ai-hero',
			strength: 'strong',
		})
		expect(
			mapDrovrShadowFact({
				kind: 'contact-event',
				event: {
					...normalized,
					domainPayload: { entitlement: { productId: 'product-ma254' } },
					id: 'contact-event-1',
					contactId: 'contact-1',
					providerIdentityId: 'identity-1',
					createdAt: normalized.occurredAt,
				},
			}),
		).toEqual([])
	})
})

describe('included entitlement facts', () => {
	const row = {
		id: 'c5_cc_row',
		userId: 'user-1',
		createdAt: '2026-10-01T00:00:00.000Z',
		deletedAt: null,
		metadata: {
			contentIds: ['workshop-2ozd9'],
			bundlePolicy: 'c5-includes-crash-course-v1',
			includedByProductId: 'product-s00zs',
		},
	}

	it('ignores the Discord role rows and rows of another policy', () => {
		expect(
			includedEntitlementFacts([
				{
					...row,
					id: 'c5_cc_dr_role',
					metadata: {
						...row.metadata,
						contentIds: undefined,
						discordRoleId: 'r',
					},
				},
				{ ...row, metadata: { ...row.metadata, bundlePolicy: 'other-v1' } },
				{ ...row, id: 'other_prefix' },
			]),
		).toEqual([])
	})

	it('dates a grant at its row, so the backfill and the live path send the same event', () => {
		const [fact] = includedEntitlementFacts([row], '2026-11-01T00:00:00.000Z')
		expect(fact).toMatchObject({
			change: 'granted',
			entitlementId: 'c5_cc_row',
			occurredAt: '2026-10-01T00:00:00.000Z',
		})
	})
})

describe('AIH_ENTITLEMENT_EVENTS_ENABLED', () => {
	it.each([
		[undefined, false],
		['', false],
		['off', false],
		['false', false],
		['on', true],
		['true', true],
		['1', true],
	])('%s reads as %s', (value, enabled) => {
		expect(
			entitlementEventsEnabled({ AIH_ENTITLEMENT_EVENTS_ENABLED: value }),
		).toBe(enabled)
	})
})

describe('an included grant and the drovr contact at the holder address', () => {
	const row = {
		id: 'c5_cc_row',
		userId: 'user-1',
		createdAt: '2026-10-01T00:00:00.000Z',
		deletedAt: null,
		metadata: {
			contentIds: ['workshop-2ozd9'],
			bundlePolicy: 'c5-includes-crash-course-v1',
			includedByProductId: 'product-s00zs',
		},
	}
	const holder = {
		id: 'aih-1',
		userId: 'user-1',
		email: 'holder@example.test',
		createdAt: '2026-10-01T00:00:00.000Z',
		updatedAt: '2026-10-01T00:00:00.000Z',
	}
	const posted: { contactId: string; type: string }[] = []
	/** drovr as it is: two contacts at one address is a conflict. */
	const record = async (
		atAddress: string[],
		overrides: Partial<EntitlementEventPorts> = {},
	) => {
		const contacts = new Set(atAddress)
		const written: object[] = []
		const delivered: { contactId: string; type: string }[] = []
		const marked: string[][] = []
		const run = recordIncludedProductEntitlementEvents({
			purchaseId: 'purch_1',
			enabled: true,
			ports: {
				readRows: async () => [row],
				readUsers: async () =>
					new Map([['user-1', { email: 'Holder@example.test', name: null }]]),
				contactOwners: async () => new Map([['aih-1', 'user-1']]),
				settleAnswer: async (_purchaseId, _address, answer) => answer,
				deliveredTo: async () => new Map(),
				markDelivered: async (...mark) => {
					marked.push(mark)
				},
				repository: async () =>
					({
						findProviderIdentity: async () => ({
							id: 'identity-1',
							contactId: 'aih-1',
							provider: 'ai-hero',
							externalId: 'user-1',
						}),
						findContactById: async () => holder,
						findContactEventBySemanticKey: async () => undefined,
						createContactEvent: async (event: object) => {
							written.push(event)
							// The mirror tells drovr about this contact too.
							contacts.add('aih-1')
							return { ...event, id: 'event-1' }
						},
					}) as never,
				drovr: async () => ({
					resolve: async (emails) =>
						new Map(
							emails.map((email) => [
								email,
								contacts.size > 1
									? { status: 'conflict' as const }
									: {
											status: 'resolved' as const,
											contactId: [...contacts][0]!,
										},
							]),
						),
					deliver: async (events) => {
						delivered.push(...events)
						return { accepted: events.length, rejected: 0 }
					},
				}),
				...overrides,
			},
		})
		const [settled] = await Promise.allSettled([run])
		return {
			result: settled.status === 'fulfilled' ? settled.value : undefined,
			error: settled.status === 'rejected' ? settled.reason : undefined,
			delivered,
			marked,
			written,
		}
	}

	it('is told to a second contact there, as well as the recorded one', async () => {
		const { result, delivered, marked } = await record(['contact-minted'])
		expect(marked).toEqual([
			['ai-hero:entitlement:c5_cc_row', 'contact-minted'],
		])
		expect(result).toMatchObject({ written: 1, drovr: { accepted: 1 } })
		expect(delivered).toEqual([
			expect.objectContaining({
				contactId: 'contact-minted',
				type: 'entitlement.granted',
			}),
		])
	})

	it('is not sent twice when the recorded contact is the one there', async () => {
		const { delivered } = await record(['aih-1'])
		expect(delivered).toEqual([])
	})

	it('reaches the contact checkout found, when checkout already wrote a second one', async () => {
		const asked: string[][] = []
		const { delivered, marked } = await record(['contact-minted', 'aih-1'], {
			settleAnswer: async (purchaseId, address, answer) => {
				asked.push([purchaseId, address, answer.status])
				return { status: 'resolved', contactId: 'contact-minted' }
			},
		})
		expect(asked).toEqual([['purch_1', 'holder@example.test', 'conflict']])
		expect(delivered.map((event) => event.contactId)).toEqual([
			'contact-minted',
		])
		expect(marked).toHaveLength(1)
	})

	it('posts nothing on a conflict checkout left no answer for', async () => {
		const { delivered, written } = await record(['contact-minted', 'aih-1'])
		expect(delivered).toEqual([])
		expect(written).toHaveLength(1)
	})

	it('never tells a contact linked to another user, even one checkout found', async () => {
		const { delivered } = await record(['contact-minted', 'aih-1'], {
			settleAnswer: async () => ({
				status: 'resolved',
				contactId: 'contact-minted',
			}),
			contactOwners: async () => new Map([['contact-minted', 'user-2']]),
		})
		expect(delivered).toEqual([])
	})

	it.each([
		['one contact at the address', ['contact-newer']],
		['a conflict there', ['contact-minted', 'aih-1']],
		['nobody drovr can find', []],
	])(
		'ends on every contact it was given to, with %s now',
		async (_name, atAddress) => {
			const { delivered, marked } = await record(atAddress, {
				readRows: async () => [
					{ ...row, deletedAt: '2026-12-01T00:00:00.000Z' },
				],
				deliveredTo: async (references) => {
					expect(references).toEqual(['ai-hero:entitlement:c5_cc_row'])
					return new Map([
						[references[0]!, new Set(['contact-minted', 'contact-older'])],
					])
				},
				...(atAddress.length === 0
					? {
							drovr: async () => ({
								resolve: async () => new Map(),
								deliver: async (events) => {
									posted.push(...events)
									return { accepted: events.length, rejected: 0 }
								},
							}),
						}
					: {}),
			})
			const sent = [...delivered, ...posted.splice(0)]
			expect(sent.map((event) => [event.contactId, event.type])).toEqual([
				['contact-minted', 'entitlement.revoked'],
				['contact-older', 'entitlement.revoked'],
			])
			expect(marked).toEqual([])
		},
	)

	it('writes the local record when the drovr lookup fails, then reports it', async () => {
		const { error, written } = await record([], {
			drovr: async () => ({
				resolve: async () => {
					throw new Error('drovr down')
				},
				deliver: async () => ({ accepted: 0, rejected: 0 }),
			}),
		})
		expect(written).toHaveLength(1)
		expect(error).toEqual(new Error('drovr down'))
	})
})
