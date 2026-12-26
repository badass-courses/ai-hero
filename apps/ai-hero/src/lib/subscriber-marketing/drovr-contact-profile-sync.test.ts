import { describe, expect, it, vi } from 'vitest'

import { DROVR_CONTACT_PROFILE_SYNC_EVENT } from '@/inngest/events/drovr'

import { PURCHASE_CONSENT_RECEIVER_PROVED } from './contact-consent'
import {
	buildContactProfileEvents,
	hasUnrevokedBuyerFact,
	buildValuePathJourneyLinks,
	contactProfileContentHash,
	kitIdentityOf,
	offerProfileSyncRequests,
	readContactProfileSnapshot,
	runContactProfileSync,
	requestContactProfileSyncSafely,
	type ContactProfileSnapshot,
	CONTACT_PROFILE_HOLDS,
	contactProfileHolds,
	parseDrovrProfileSyncConfig,
	splitSendTimeFields,
} from './drovr-contact-profile-sync'
import {
	findEvergreenOffer,
	type DrovrPersonalizeRepository,
} from './drovr-personalize'
import type { ContactRecord, ContactState, SideEffectIntent } from './types'
import { personalizeValuePathEmailWithAnchoredLinks } from './value-path-email-executor'
import { createMemoryValuePathLinkAnchorStore } from './value-path-link-anchor'

import { createMemoryContactProfileVersionStore } from './contact-profile-version'
import type { DrovrShadowEvent } from './drovr-shadow-emitter'

const occurredAt = '2026-09-26T17:00:00.000Z'

describe('buyer fact scope', () => {
	it('resolves persisted grants from their semantic keys when SQL has no domainPayload', () => {
		const grant = {
			eventType: 'entitlement.granted',
			occurredAt,
			semanticIdempotencyKey:
				'ai-hero:entitlement.granted:purchase-transfer:transfer-1',
		}
		const revoke = {
			eventType: 'entitlement.revoked',
			occurredAt,
			semanticIdempotencyKey:
				'ai-hero:entitlement.revoked:purchase-transfer:transfer-1',
		}
		expect(hasUnrevokedBuyerFact([grant])).toBe(true)
		expect(hasUnrevokedBuyerFact([grant, revoke])).toBe(false)
		expect(
			hasUnrevokedBuyerFact([
				grant,
				{
					...revoke,
					semanticIdempotencyKey: 'ai-hero:entitlement.revoked:another-grant',
				},
			]),
		).toBe(true)
	})
	const fact = (
		eventType: string,
		entitlementId: string,
		occurredAt = '2026-11-01T12:00:00.000Z',
	) => ({
		eventType,
		occurredAt,
		domainPayload: { entitlement: { entitlementId } },
	})
	it('admits purchases and live grants, but not empty history or revoked-only history', () => {
		expect(hasUnrevokedBuyerFact([])).toBe(false)
		expect(hasUnrevokedBuyerFact([fact('purchase.recorded', '')])).toBe(true)
		expect(hasUnrevokedBuyerFact([fact('entitlement.granted', 'a')])).toBe(true)
		expect(hasUnrevokedBuyerFact([fact('entitlement.revoked', 'a')])).toBe(
			false,
		)
	})
	it('matches revocation to the grant id, treats equal timestamps as revoked, and permits later restoration', () => {
		const grant = fact('entitlement.granted', 'a')
		const revoke = fact('entitlement.revoked', 'a')
		expect(hasUnrevokedBuyerFact([grant, revoke])).toBe(false)
		expect(
			hasUnrevokedBuyerFact([grant, fact('entitlement.revoked', 'b')]),
		).toBe(true)
		expect(
			hasUnrevokedBuyerFact([
				revoke,
				fact('entitlement.granted', 'a', '2026-11-02T12:00:00.000Z'),
			]),
		).toBe(true)
		expect(
			hasUnrevokedBuyerFact([revoke, grant, fact('purchase.recorded', '')]),
		).toBe(true)
	})
	it('does not accept a grant missing its identity or time', () => {
		expect(
			hasUnrevokedBuyerFact([
				{ eventType: 'entitlement.granted', occurredAt, domainPayload: {} },
			]),
		).toBe(false)
		expect(
			hasUnrevokedBuyerFact([fact('entitlement.granted', 'a', 'invalid')]),
		).toBe(false)
	})
})

describe('contact profile sync: the events drovr stores', () => {
	it('ships off: only true or 1 turns it on', () => {
		expect(parseDrovrProfileSyncConfig({})).toEqual({
			enabled: false,
			reason: 'AIH_DROVR_PROFILE_SYNC is not set',
		})
		for (const value of ['false', '0', 'on', 'yes', ' '])
			expect(
				parseDrovrProfileSyncConfig({ AIH_DROVR_PROFILE_SYNC: value }).enabled,
			).toBe(false)
		for (const value of ['true', '1', ' TRUE '])
			expect(
				parseDrovrProfileSyncConfig({ AIH_DROVR_PROFILE_SYNC: value }),
			).toEqual({ enabled: true })
	})

	it('holds are the five reasons that stop a send without being a suppression', () => {
		expect(CONTACT_PROFILE_HOLDS).toEqual([
			'stale-state',
			'identity-conflict',
			'support-intent',
			'team-sales-intent',
			'contact-email-missing',
		])
		// Suppressions have drovr's own rows (#324); they are not holds.
		expect(
			contactProfileHolds([
				'unsubscribed',
				'support-intent',
				'suppressed',
				'stale-state',
				'bounced',
				'complained',
				'support-intent',
			]),
		).toEqual(['stale-state', 'support-intent'])
	})

	it('addresses every event to org-aihero / contact-directory with the agreed keys', () => {
		const events = buildContactProfileEvents({
			contactId: 'contact-1',
			profileVersion: 7,
			occurredAt,
			profile: {
				email: 'learner@example.test',
				firstName: 'Ada',
				holds: ['support-intent'],
			},
			links: [
				{
					journeyId: 'value-path-skills-course',
					emailKey: 'ai-hero-skills-workflow.email-2',
					issuedAt: '2026-09-26T16:49:05.594Z',
					expiresAt: '2027-01-24T16:49:05.594Z',
					variables: { aih_value_path_answer_1_url: 'https://x.test/a' },
					sendTimeFields: [],
				},
			],
			offers: [
				{
					journeyId: 'crash-course-evergreen-offer',
					couponId: 'coupon-9',
					variables: { aih_offer_url: 'https://x.test/o' },
				},
			],
		})
		expect(events).toEqual([
			{
				tenantId: 'org-aihero',
				contactId: 'contact-1',
				journeyId: 'contact-directory',
				type: 'contact.profile.updated',
				occurredAt,
				idempotencyKey: 'profile:contact-1:7',
				payload: {
					profileVersion: 7,
					email: 'learner@example.test',
					firstName: 'Ada',
					holds: ['support-intent'],
				},
			},
			{
				tenantId: 'org-aihero',
				contactId: 'contact-1',
				journeyId: 'contact-directory',
				type: 'contact.links.issued',
				occurredAt,
				idempotencyKey:
					'links:contact-1:value-path-skills-course:ai-hero-skills-workflow.email-2:2026-09-26T16:49:05.594Z:v7',
				payload: {
					profileVersion: 7,
					journeyId: 'value-path-skills-course',
					emailKey: 'ai-hero-skills-workflow.email-2',
					issuedAt: '2026-09-26T16:49:05.594Z',
					expiresAt: '2027-01-24T16:49:05.594Z',
					variables: { aih_value_path_answer_1_url: 'https://x.test/a' },
					sendTimeFields: [],
				},
			},
			{
				tenantId: 'org-aihero',
				contactId: 'contact-1',
				journeyId: 'contact-directory',
				type: 'contact.offer.issued',
				occurredAt,
				idempotencyKey: 'offer:contact-1:coupon-9:v7',
				payload: {
					profileVersion: 7,
					journeyId: 'crash-course-evergreen-offer',
					variables: { aih_offer_url: 'https://x.test/o' },
				},
			},
		])
	})

	it('re-sends an unchanged link and offer under a new key at the next version', () => {
		// drovr's directory keeps a link or offer only at a higher version; an
		// unchanged one re-sent at v+1 under its old key was deduped away, and
		// drovr #435 then read the contact as stale forever.
		const at = (profileVersion: number) =>
			buildContactProfileEvents({
				contactId: 'contact-1',
				profileVersion,
				occurredAt,
				profile: { email: 'learner@example.test', firstName: 'Ada', holds: [] },
				links: [
					{
						journeyId: 'value-path-skills-course',
						emailKey: 'ai-hero-skills-workflow.email-2',
						issuedAt: '2026-09-26T16:49:05.594Z',
						expiresAt: '2027-01-24T16:49:05.594Z',
						variables: {},
						sendTimeFields: [],
					},
				],
				offers: [
					{
						journeyId: 'crash-course-evergreen-offer',
						couponId: 'coupon-9',
						variables: {},
					},
				],
			}).map((event) => event.idempotencyKey)
		const [, linkAt7, offerAt7] = at(7)
		const [, linkAt8, offerAt8] = at(8)
		// A replay at the same version keeps its key: drovr still dedupes it.
		expect(at(7)).toEqual(at(7))
		expect(linkAt8).not.toBe(linkAt7)
		expect(offerAt8).not.toBe(offerAt7)
		expect(linkAt8).toMatch(/:v8$/)
		expect(offerAt8).toMatch(/:v8$/)
	})

	it('names the send-time stamps drovr fills with the send dueAt, and keeps them out of the stored variables', () => {
		expect(
			splitSendTimeFields({
				aih_course_started_at: '2026-09-26T17:00:00.000Z',
				aih_value_path_answer_1_url: 'https://x.test/a',
			}),
		).toEqual({
			variables: { aih_value_path_answer_1_url: 'https://x.test/a' },
			sendTimeFields: ['aih_course_started_at'],
		})
		expect(
			splitSendTimeFields({
				aih_course_completed_at: '2026-09-26T17:00:00.000Z',
				aih_value_path_certificate_url: 'https://x.test/c',
			}),
		).toEqual({
			variables: { aih_value_path_certificate_url: 'https://x.test/c' },
			sendTimeFields: ['aih_course_completed_at'],
		})
	})
})

describe('contact profile sync: journey links', () => {
	const answerPage = (emailId: string, position: number) => ({
		id: `answer-${emailId}-${position}`,
		type: 'value-path-page' as const,
		fields: {
			kind: 'answer' as const,
			slug: `${emailId}-choice-${position}`,
			sequenceId: 'ai-hero-skills-workflow',
			emailId,
			position,
			optionValue: `option-${position}`,
		},
	})
	// Every email links answers except email-6 (content complete), as in prod.
	const answerPages = [
		answerPage('email-0', 1),
		answerPage('email-1', 1),
		answerPage('email-2', 1),
		answerPage('email-2', 2),
		answerPage('email-3', 1),
		answerPage('email-4', 1),
		answerPage('email-5', 1),
		answerPage('email-7', 1),
	]
	const base = {
		contactId: 'contact-1',
		kitSubscriberId: 'kit-1',
		valuePathSlug: 'ai-hero-skills-workflow',
		answerPages,
		baseUrl: 'https://www.aihero.dev',
		pathTokenSecret: 'test-secret',
	}

	it('issues every email of the path eagerly, each with a link window', async () => {
		const linkAnchors = createMemoryValuePathLinkAnchorStore()
		const links = await buildValuePathJourneyLinks({
			...base,
			linkAnchors,
			now: '2026-09-26T17:00:00.000Z',
		})
		expect(links.map((link) => link.emailKey)).toEqual(
			[0, 1, 2, 3, 4, 5, 6, 7].map(
				(index) => `ai-hero-skills-workflow.email-${index}`,
			),
		)
		for (const link of links) {
			expect(link.journeyId).toBe('value-path-skills-course')
			expect(link.issuedAt).toBe('2026-09-26T17:00:00.000Z')
			expect(link.expiresAt).toBe('2027-01-24T17:00:00.000Z')
		}
		expect(links[0]?.sendTimeFields).toEqual(['aih_course_started_at'])
		expect(links[7]?.sendTimeFields).toEqual(['aih_course_completed_at'])
		expect(links[2]?.sendTimeFields).toEqual([])
		expect(Object.keys(links[2]?.variables ?? {})).toContain(
			'aih_value_path_answer_2_url',
		)
	})

	it("matches live personalize at a later dueAt in the same window, stamps aside (drovr's shadow compare)", async () => {
		const linkAnchors = createMemoryValuePathLinkAnchorStore()
		const links = await buildValuePathJourneyLinks({
			...base,
			linkAnchors,
			now: '2026-09-26T17:00:00.000Z',
		})
		const dueAt = '2026-10-20T09:30:00.000Z'
		for (const link of links) {
			const live = await personalizeValuePathEmailWithAnchoredLinks({
				...base,
				emailResourceId: link.emailKey,
				now: dueAt,
				linkAnchors,
			})
			expect(live.passed).toBe(true)
			const rendered = { ...link.variables }
			for (const key of link.sendTimeFields) rendered[key] = dueAt
			expect(rendered).toEqual(live.fields)
		}
	})

	it('sends rotated links as a normal version at day 91 after a profile-only day-60 re-statement', async () => {
		const linkAnchors = createMemoryValuePathLinkAnchorStore()
		let clock = Date.parse(occurredAt)
		const snapshot = async (): Promise<ContactProfileSnapshot> => ({
			occurredAt: new Date(clock).toISOString(),
			profile: { email: 'quiet@example.test', firstName: null, holds: [] },
			links: await buildValuePathJourneyLinks({
				...base,
				linkAnchors,
				now: new Date(clock).toISOString(),
			}),
			offers: [],
		})
		const store = createMemoryContactProfileVersionStore({
			now: () => new Date(clock).toISOString(),
		})
		await store.versionFor(
			base.contactId,
			contactProfileContentHash(await snapshot()),
		)
		await store.acknowledge(base.contactId, 1)
		const deliver = vi.fn(async (_events: DrovrShadowEvent[]) => ({
			accepted: 1,
			rejected: 0,
		}))
		const run = () =>
			runContactProfileSync({
				event: { data: { contactId: base.contactId, reason: 'reconcile' } },
				step: {
					run: async (_id, callback) => callback(),
					sendEvent: async () => undefined,
				},
				env: { AIH_DROVR_PROFILE_SYNC: 'true' },
				readSnapshot: snapshot,
				versionFor: store.versionFor,
				acknowledge: store.acknowledge,
				deliver,
				ownedPath: async () => base.valuePathSlug,
				onSendingJourney: async () => true,
				birth: async () => undefined,
				now: () => clock,
			})
		clock += 60 * 86400000
		await expect(run()).resolves.toMatchObject({
			status: 'sent',
			profileVersion: 1,
			links: 0,
		})
		expect(deliver.mock.calls[0]![0]).toHaveLength(1)
		clock += 29 * 86400000
		await expect(run()).resolves.toEqual({
			status: 'skipped',
			reason: 'unchanged',
		})
		clock += 2 * 86400000
		await expect(run()).resolves.toMatchObject({
			status: 'sent',
			profileVersion: 2,
			links: 8,
		})
		const events = deliver.mock.calls[1]![0]
		expect(
			events.filter((event) => event.type === 'contact.links.issued'),
		).toHaveLength(8)
		expect(events[0]!.idempotencyKey).toBe('profile:contact-1:2')
	})

	it('skips an email whose personalization would be held, and never anchors it', async () => {
		const linkAnchors = createMemoryValuePathLinkAnchorStore()
		const insert = vi.spyOn(linkAnchors, 'insert')
		const links = await buildValuePathJourneyLinks({
			...base,
			// email-3 has two answers without positions: held.
			answerPages: [
				...answerPages.filter((page) => page.fields.emailId !== 'email-3'),
				{
					...answerPage('email-3', 1),
					fields: { ...answerPage('email-3', 1).fields, position: undefined },
				},
				{
					...answerPage('email-3', 2),
					fields: { ...answerPage('email-3', 2).fields, position: undefined },
				},
			],
			linkAnchors,
			now: '2026-09-26T17:00:00.000Z',
		})
		expect(links.map((link) => link.emailKey)).not.toContain(
			'ai-hero-skills-workflow.email-3',
		)
		expect(links).toHaveLength(7)
		expect(insert).toHaveBeenCalledTimes(7)
		expect(insert.mock.calls.map(([key]) => key.emailResourceId)).not.toContain(
			'ai-hero-skills-workflow.email-3',
		)
	})

	it('issues nothing for an email whose anchor store is unavailable (drovr then asks live)', async () => {
		const links = await buildValuePathJourneyLinks({
			...base,
			linkAnchors: {
				find: async () => {
					throw new Error('store down')
				},
				insert: async () => 'inserted',
			},
			now: '2026-09-26T17:00:00.000Z',
		})
		expect(links).toEqual([])
	})
})

describe('contact profile sync: one contact snapshot', () => {
	const now = '2026-09-26T17:00:00.000Z'
	const contact: ContactRecord = {
		id: 'contact-1',
		email: ' Ada@Example.TEST ',
		name: 'Ada Lovelace',
		lifecycle: 'nurture-ready',
		isProvisional: false,
		createdAt: now,
		updatedAt: now,
	}
	const state = {
		id: 'state-1',
		contactId: 'contact-1',
		lifecycle: 'nurture-ready',
		reviewSignals: [] as string[],
	} as unknown as ContactState
	const answerPages = [0, 1, 2, 3, 4, 5, 7].map((index) => ({
		id: `answer-${index}`,
		type: 'value-path-page' as const,
		fields: {
			kind: 'answer' as const,
			slug: `email-${index}-choice`,
			sequenceId: 'ai-hero-skills-workflow',
			emailId: `email-${index}`,
			position: 1,
		},
	}))
	function repository(
		overrides: {
			state?: ContactState
			unsubscribed?: number
			coupon?: SideEffectIntent
			contact?: ContactRecord
		} = {},
	): DrovrPersonalizeRepository {
		const current = overrides.contact ?? contact
		return {
			findContactById: (id) => (id === current.id ? current : undefined),
			findCurrentContactState: () => overrides.state ?? state,
			findContactEventsByType: (_, type) =>
				type === 'contact.unsubscribed'
					? Array(overrides.unsubscribed ?? 0).fill({})
					: [],
			findValuePathEmailSideEffectIntentsByContact: () => [],
			findSideEffectIntentByIdempotencyKey: (key) =>
				key === 'contact:contact-1:evergreen:coupon'
					? overrides.coupon
					: undefined,
		}
	}
	const read = (
		repo: DrovrPersonalizeRepository,
		extra: { valuePathSlug?: string; identityConflict?: boolean } = {},
	) =>
		readContactProfileSnapshot({
			repository: repo,
			contactId: 'contact-1',
			kitIdentity: {
				kitSubscriberId: 'kit-1',
				identityConflict: extra.identityConflict ?? false,
			},
			valuePathSlug: extra.valuePathSlug,
			answerPages,
			baseUrl: 'https://www.aihero.dev',
			pathTokenSecret: 'test-secret',
			linkAnchors: createMemoryValuePathLinkAnchorStore(),
			now,
		})

	it('answers undefined for a contact ai-hero does not have', async () => {
		await expect(
			readContactProfileSnapshot({
				repository: repository(),
				contactId: 'nobody',
				kitIdentity: { identityConflict: false },
				answerPages,
				baseUrl: 'https://www.aihero.dev',
				pathTokenSecret: 'test-secret',
				linkAnchors: createMemoryValuePathLinkAnchorStore(),
				now,
			}),
		).resolves.toBeUndefined()
	})

	it('profiles the contact exactly as live personalize addresses it, and issues the path eagerly', async () => {
		const snapshot = await read(repository(), {
			valuePathSlug: 'ai-hero-skills-workflow',
		})
		expect(snapshot?.profile).toEqual({
			email: 'ada@example.test',
			firstName: 'Ada',
			holds: [],
		})
		expect(snapshot?.links).toHaveLength(8)
		expect(snapshot?.offers).toEqual([])
		expect(snapshot?.occurredAt).toBe(now)
	})

	it('issues no links without a path to issue', async () => {
		const snapshot = await read(repository())
		expect(snapshot?.links).toEqual([])
	})

	it('carries holds, and issues no links (so no first issue) for a contact that cannot be sent', async () => {
		const held = await read(
			repository({
				state: { ...state, reviewSignals: ['support'] } as ContactState,
			}),
			{ valuePathSlug: 'ai-hero-skills-workflow', identityConflict: true },
		)
		expect(held?.profile.holds).toEqual(['identity-conflict', 'support-intent'])
		expect(held?.links).toEqual([])
		const unsubscribed = await read(repository({ unsubscribed: 1 }), {
			valuePathSlug: 'ai-hero-skills-workflow',
		})
		// A suppression is drovr's own row, not a hold; it still issues nothing.
		expect(unsubscribed?.profile.holds).toEqual([])
		expect(unsubscribed?.links).toEqual([])
	})

	describe('purchase consent basis on the profile (ruling 3n3ql6tzzof5s)', () => {
		const PURCHASE = 'stale-state-init:3n3ql6tzzof5s:purchase'
		const buyer = { ...contact, userId: 'user-1' }
		const purchaseState = (changed: Partial<ContactRecord> = {}) =>
			repository({
				contact: { ...buyer, ...changed },
				state: {
					...state,
					lifecycle: 'customer',
					lastEventId: PURCHASE,
				} as ContactState,
			})
		const record = {
			id: 'consent-1',
			contactId: 'contact-1',
			basis: 'purchase' as const,
			source: 'purchase' as const,
			productId: 'product-s00zs',
			purchaseId: 'purchase-1',
			purchasedAt: '2026-11-04T10:00:00.000Z',
			userId: 'user-1',
			email: 'ada@example.test',
			stateEventId: PURCHASE,
			recordedAt: now,
		}
		const readWith = (
			repo: DrovrPersonalizeRepository,
			extra: {
				readPurchaseConsent?: (
					id: string,
				) => Promise<
					typeof record | undefined | { refusal: 'consent-schema-missing' }
				>
				purchaseConsentReceiverProved?: boolean
			},
		) =>
			readContactProfileSnapshot({
				repository: repo,
				contactId: 'contact-1',
				kitIdentity: { kitSubscriberId: 'kit-1', identityConflict: false },
				answerPages,
				baseUrl: 'https://www.aihero.dev',
				pathTokenSecret: 'test-secret',
				linkAnchors: createMemoryValuePathLinkAnchorStore(),
				now,
				...extra,
			})

		it('carries the basis with provenance, and stays held until the receiver is proved', async () => {
			const read = vi.fn(async () => record)
			const held = await readWith(purchaseState(), { readPurchaseConsent: read })
			expect(read).toHaveBeenCalledWith('contact-1')
			expect(held?.profile).toMatchObject({
				holds: ['purchase-consent-unproved'],
				consent: {
					basis: 'purchase',
					source: 'purchase',
					productId: 'product-s00zs',
					purchaseId: 'purchase-1',
					purchasedAt: '2026-11-04T10:00:00.000Z',
				},
			})
			const released = await readWith(purchaseState(), {
				readPurchaseConsent: read,
				purchaseConsentReceiverProved: true,
			})
			expect(released?.profile.holds).toEqual([])
			expect(released?.profile.consent?.basis).toBe('purchase')
		})

		it.each([
			['no reader wired', undefined],
			['no consent row', async (): Promise<typeof record | undefined> => undefined],
			[
				'a row for another init',
				async (): Promise<typeof record | undefined> => ({
					...record,
					stateEventId: 'stale-state-init:other1:purchase',
				}),
			],
		] as const)('fails closed with %s', async (_, readPurchaseConsent) => {
			const snapshot = await readWith(purchaseState(), {
				readPurchaseConsent,
				purchaseConsentReceiverProved: true,
			})
			expect(snapshot?.profile.holds).toEqual(['consent-record-missing'])
			expect(snapshot?.profile.consent).toBeUndefined()
		})

		it.each([
			['the contact now has another address', { email: 'bob@example.test' }],
			['the contact is now linked to another user', { userId: 'user-2' }],
			['the contact lost its user link', { userId: null }],
		] as const)(
			'never attaches or releases the basis when %s',
			async (_, changed) => {
				const snapshot = await readWith(purchaseState(changed), {
					readPurchaseConsent: async () => record,
					purchaseConsentReceiverProved: true,
				})
				expect(snapshot?.profile.holds).toEqual(['consent-identity-changed'])
				expect(snapshot?.profile.consent).toBeUndefined()
			},
		)

		it('holds with a structured reason when the consent table is not deployed', async () => {
			const snapshot = await readWith(purchaseState(), {
				readPurchaseConsent: async () => ({
					refusal: 'consent-schema-missing' as const,
				}),
				purchaseConsentReceiverProved: true,
			})
			expect(snapshot?.profile.holds).toEqual(['consent-schema-missing'])
			expect(snapshot?.profile.consent).toBeUndefined()
		})

		it('production wiring keeps the hold: release is a reviewed constant, off', async () => {
			const snapshot = await readWith(purchaseState(), {
				readPurchaseConsent: async () => record,
				purchaseConsentReceiverProved: PURCHASE_CONSENT_RECEIVER_PROVED,
			})
			expect(snapshot?.profile.holds).toEqual(['purchase-consent-unproved'])
		})

		it('never reads consent, or changes the profile, for any other state', async () => {
			const read = vi.fn(async () => record)
			const kitInit = await readWith(
				repository({
					state: {
						...state,
						lastEventId: 'stale-state-init:3n3qidvgjksdl:kit-only',
					} as ContactState,
				}),
				{ readPurchaseConsent: read, purchaseConsentReceiverProved: true },
			)
			const ordinary = await readWith(repository(), { readPurchaseConsent: read })
			expect(read).not.toHaveBeenCalled()
			for (const snapshot of [kitInit, ordinary]) {
				// The pre-#845 profile shape, so its content hash is unchanged.
				expect(Object.keys(snapshot!.profile).sort()).toEqual([
					'email',
					'firstName',
					'holds',
				])
				expect(snapshot?.profile.holds).toEqual([])
			}
		})
	})

	it('marks a contact with no ContactState as never classified, but not a stale one', async () => {
		const stateless: DrovrPersonalizeRepository = {
			...repository(),
			findCurrentContactState: () => undefined,
		}
		const missing = await read(stateless)
		expect(missing?.profile.holds).toEqual(['stale-state'])
		expect(missing?.noMarketingState).toBe(true)
		const stale = await read(
			repository({
				state: { ...state, lifecycle: 'stale' } as ContactState,
			}),
		)
		expect(stale?.profile.holds).toEqual(['stale-state'])
		expect(stale?.noMarketingState).toBeUndefined()
		expect((await read(repository()))?.noMarketingState).toBeUndefined()
	})

	it('carries the issued evergreen offer with the fields live personalize answers', async () => {
		const coupon = {
			id: 'intent-coupon',
			contactId: 'contact-1',
			status: 'completed',
			metadata: {
				couponId: 'coupon-9',
				// The personalize suite's offer shape.
				offer: {
					productId: 'product-ma254',
					amountOffCents: 10000,
					maxUses: 1,
					exclusive: true,
					regularPriceCents: 29900,
					effectivePriceCents: 19900,
					issueAt: now,
					expiresAt: '2026-10-03T09:59:59.000Z',
					timezone: 'Pacific/Kiritimati',
					timezoneSource: 'fallback',
				},
			},
		} as unknown as SideEffectIntent
		const repo = repository({ coupon })
		const snapshot = await read(repo)
		const live = await findEvergreenOffer({
			repository: repo,
			contactId: 'contact-1',
			origin: 'https://www.aihero.dev',
		})
		expect(live).toBeDefined()
		expect(snapshot?.offers).toEqual([
			{
				journeyId: 'crash-course-evergreen-offer',
				couponId: 'coupon-9',
				variables: live?.variables,
			},
		])
	})
})

describe('contact profile sync: requests', () => {
	it('uses the stable source-fact id for buyer sync requests', () => {
		const send = vi.fn()
		for (let replay = 0; replay < 2; replay++) {
			requestContactProfileSyncSafely(
				{ contactId: 'buyer-1', reason: 'reconcile' },
				{
					env: { AIH_DROVR_PROFILE_SYNC: 'true' },
					send,
					eventId: 'buyer-profile:fact-1',
				},
			)
		}
		expect(send).toHaveBeenCalledWith({
			id: 'buyer-profile:fact-1',
			name: DROVR_CONTACT_PROFILE_SYNC_EVENT,
			data: { contactId: 'buyer-1', reason: 'reconcile' },
		})
		expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
	})

	it('asks for nothing while the flag is off, and never throws into the caller', async () => {
		const send = vi.fn(async () => undefined)
		requestContactProfileSyncSafely(
			{ contactId: 'contact-1', reason: 'journey-entered' },
			{ env: {}, send },
		)
		expect(send).not.toHaveBeenCalled()
		requestContactProfileSyncSafely(
			{ contactId: 'contact-1', reason: 'journey-entered' },
			{ env: { AIH_DROVR_PROFILE_SYNC: 'true' }, send },
		)
		expect(send).toHaveBeenCalledWith({
			name: DROVR_CONTACT_PROFILE_SYNC_EVENT,
			data: { contactId: 'contact-1', reason: 'journey-entered' },
		})
		expect(() =>
			requestContactProfileSyncSafely(
				{ contactId: 'contact-1', reason: 'journey-entered' },
				{
					env: { AIH_DROVR_PROFILE_SYNC: 'true' },
					send: () => {
						throw new Error('inngest down')
					},
				},
			),
		).not.toThrow()
	})

	it('asks for one offer sync per coupon issued in a sender run, only while on', () => {
		const results = [
			{
				status: 'completed' as const,
				intentId: 'i1',
				contactId: 'c1',
				couponId: 'k1',
			},
			{ status: 'retry' as const, intentId: 'i2', attempts: 1, error: 'x' },
			{
				status: 'completed' as const,
				intentId: 'i3',
				contactId: 'c3',
				couponId: 'k3',
			},
			{ status: 'failed' as const, intentId: 'i4', error: 'x' },
		]
		expect(
			offerProfileSyncRequests(results, { enabled: false, reason: 'off' }),
		).toEqual([])
		expect(offerProfileSyncRequests(results, { enabled: true })).toEqual([
			{
				name: DROVR_CONTACT_PROFILE_SYNC_EVENT,
				data: { contactId: 'c1', reason: 'offer-issued' },
			},
			{
				name: DROVR_CONTACT_PROFILE_SYNC_EVENT,
				data: { contactId: 'c3', reason: 'offer-issued' },
			},
		])
	})

	it('reads one Kit identity as the subscriber, and two as a conflict with none chosen', () => {
		expect(kitIdentityOf([])).toEqual({ identityConflict: false })
		expect(kitIdentityOf(['kit-1'])).toEqual({
			kitSubscriberId: 'kit-1',
			identityConflict: false,
		})
		expect(kitIdentityOf(['kit-1', 'kit-2'])).toEqual({
			identityConflict: true,
		})
	})
})

describe('contact profile content hash', () => {
	const snapshot: ContactProfileSnapshot = {
		occurredAt: '2026-09-26T17:00:00.000Z',
		profile: { email: 'a@example.test', firstName: 'Ada', holds: [] },
		links: [
			{
				journeyId: 'value-path-skills-course',
				emailKey: 'ai-hero-skills-workflow.email-1',
				issuedAt: '2026-09-26T16:00:00.000Z',
				expiresAt: '2027-01-24T16:00:00.000Z',
				variables: { a: '1' },
				sendTimeFields: [],
			},
			{
				journeyId: 'value-path-skills-course',
				emailKey: 'ai-hero-skills-workflow.email-0',
				issuedAt: '2026-09-26T16:00:00.000Z',
				expiresAt: '2027-01-24T16:00:00.000Z',
				variables: { b: '2' },
				sendTimeFields: ['aih_course_started_at'],
			},
		],
		offers: [],
	}

	it('ignores when the snapshot was read and the order links come in', () => {
		const laterReversed: ContactProfileSnapshot = {
			...snapshot,
			occurredAt: '2026-09-26T19:00:00.000Z',
			links: [...snapshot.links].reverse(),
		}
		expect(contactProfileContentHash(laterReversed)).toBe(
			contactProfileContentHash(snapshot),
		)
		expect(contactProfileContentHash(snapshot)).toMatch(/^[0-9a-f]{64}$/)
	})

	it('changes with any hold, address, name, link window or offer', () => {
		const base = contactProfileContentHash(snapshot)
		for (const changed of [
			{
				...snapshot,
				profile: { ...snapshot.profile, holds: ['support-intent'] },
			},
			{
				...snapshot,
				profile: { ...snapshot.profile, email: 'b@example.test' },
			},
			{ ...snapshot, profile: { ...snapshot.profile, firstName: null } },
			{
				...snapshot,
				links: [
					{ ...snapshot.links[0]!, issuedAt: '2026-12-25T16:00:00.000Z' },
					snapshot.links[1]!,
				],
			},
			{
				...snapshot,
				offers: [
					{
						journeyId: 'crash-course-evergreen-offer',
						couponId: 'k1',
						variables: { o: '1' },
					},
				],
			},
		])
			expect(contactProfileContentHash(changed)).not.toBe(base)
	})
})
