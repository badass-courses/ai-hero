import { describe, expect, it } from 'vitest'

import { InMemorySubscriberMarketingRepository } from './dry-run'
import { DROVR_CONTACT_DIRECTORY_JOURNEY_ID, mapDrovrShadowFact } from './drovr-shadow-emitter'
import {
	ensureBuyerContact,
	purchaseRecordedOwnerSemanticKey,
	purchaseRecordedSemanticKey,
	writePurchaseRecordedContactEvents,
	type PurchaseRecordedSource,
} from './lifecycle-contact-events'
import { rehomePurchaseRecordedToOwner } from './purchase-owner-rehome'

const NOW = '2026-12-10T10:00:00.000Z'

const checkout: PurchaseRecordedSource = {
	purchaseId: 'purchase-synthetic-1',
	userId: 'user-payer',
	email: 'payer@example.test',
	name: 'Payer',
	productId: 'product-synthetic',
	status: 'Valid',
	totalAmount: '199',
	purchasedAt: '2026-12-08T12:00:00.000Z',
}

/** The purchase as it is after moving to someone else. */
const movedTo = (
	userId: string,
	email: string,
	overrides: Partial<PurchaseRecordedSource> = {},
): PurchaseRecordedSource => ({ ...checkout, userId, email, name: null, ...overrides })

function seedContact(
	repository: InMemorySubscriberMarketingRepository,
	args: { email: string; userId?: string },
) {
	return repository.createContact({
		userId: args.userId ?? null,
		email: args.email,
		name: null,
		lifecycle: 'classified',
		isProvisional: false,
		createdAt: NOW,
		updatedAt: NOW,
	})
}

/** The state Whistler traced: the fact sits on the checkout contact. */
async function checkoutRecorded() {
	const repository = new InMemorySubscriberMarketingRepository()
	await ensureBuyerContact({ repository, buyer: checkout, now: NOW })
	const result = await writePurchaseRecordedContactEvents({
		repository,
		rows: [checkout],
		now: NOW,
	})
	const payerContactId = result.written[0]!.contactId
	return { repository, payerContactId }
}

const factsOn = (
	repository: InMemorySubscriberMarketingRepository,
	contactId: string,
) => repository.findContactEventsByType(contactId, 'purchase.recorded')

describe('re-home purchase.recorded on owner change', () => {
	it('the checkout-time writer never reaches the new owner (the bug)', async () => {
		const { repository } = await checkoutRecorded()
		const owner = seedContact(repository, { email: 'owner@example.test' })

		const result = await writePurchaseRecordedContactEvents({
			repository,
			rows: [movedTo('user-owner', 'owner@example.test')],
			now: NOW,
		})

		expect(result.counts.written).toBe(0)
		expect(factsOn(repository, owner.id)).toHaveLength(0)
	})

	it('writes the fact on the owner contact matched by user id', async () => {
		const { repository, payerContactId } = await checkoutRecorded()
		const owner = seedContact(repository, {
			email: 'unrelated@example.test',
			userId: 'user-owner',
		})

		const outcome = await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', 'owner@example.test'),
			now: NOW,
		})

		expect(outcome).toMatchObject({ status: 'written', contactIds: [owner.id] })
		const [fact] = factsOn(repository, owner.id)
		expect(fact?.semanticIdempotencyKey).toBe(
			purchaseRecordedOwnerSemanticKey('purchase-synthetic-1', 'user-owner'),
		)
		expect(fact?.occurredAt).toBe(checkout.purchasedAt)
		// The checkout-time record is kept, not retracted.
		expect(factsOn(repository, payerContactId)).toHaveLength(1)
	})

	it('writes the fact on the owner contact matched by email when userId is NULL', async () => {
		const { repository } = await checkoutRecorded()
		const owner = seedContact(repository, { email: 'owner@example.test' })

		const outcome = await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', 'owner@example.test'),
			now: NOW,
		})

		expect(outcome).toMatchObject({ status: 'written', contactIds: [owner.id] })
		expect(factsOn(repository, owner.id)).toHaveLength(1)
	})

	it('ensures a contact for an owner who has none', async () => {
		const { repository } = await checkoutRecorded()

		const outcome = await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', 'owner@example.test'),
			now: NOW,
		})

		expect(outcome.status).toBe('written')
		const created = repository.findContactByUserId('user-owner')
		expect(created).toBeDefined()
		expect(factsOn(repository, created!.id)).toHaveLength(1)
	})

	it('writes nothing the second time', async () => {
		const { repository } = await checkoutRecorded()
		const owner = seedContact(repository, { email: 'owner@example.test' })
		const source = movedTo('user-owner', 'owner@example.test')

		await rehomePurchaseRecordedToOwner({ repository, source, now: NOW })
		const again = await rehomePurchaseRecordedToOwner({ repository, source, now: NOW })

		expect(again).toMatchObject({ status: 'skipped', reason: 'already-recorded' })
		expect(factsOn(repository, owner.id)).toHaveLength(1)
	})

	it('writes nothing when the owner already holds the checkout-time record', async () => {
		const { repository, payerContactId } = await checkoutRecorded()

		const outcome = await rehomePurchaseRecordedToOwner({
			repository,
			// "Moved" to a user who resolves to the same contact.
			source: { ...checkout },
			now: NOW,
		})

		expect(outcome).toMatchObject({ status: 'skipped', reason: 'already-recorded' })
		expect(factsOn(repository, payerContactId)).toHaveLength(1)
	})

	it('gives a third owner their own record', async () => {
		const { repository } = await checkoutRecorded()
		const second = seedContact(repository, { email: 'second@example.test' })
		const third = seedContact(repository, { email: 'third@example.test' })

		await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-second', 'second@example.test'),
			now: NOW,
		})
		await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-third', 'third@example.test'),
			now: NOW,
		})

		expect(factsOn(repository, second.id)).toHaveLength(1)
		expect(factsOn(repository, third.id)).toHaveLength(1)
	})

	it('dry run reports the contact and writes and creates nothing', async () => {
		const { repository } = await checkoutRecorded()
		const owner = seedContact(repository, { email: 'owner@example.test' })
		const contactsBefore = repository.contacts.size

		const found = await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', 'owner@example.test'),
			dryRun: true,
		})
		const none = await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-nobody', 'nobody@example.test'),
			dryRun: true,
		})

		expect(found).toEqual({ status: 'would-write', contactIds: [owner.id] })
		expect(none).toEqual({ status: 'would-create' })
		expect(factsOn(repository, owner.id)).toHaveLength(0)
		expect(repository.contacts.size).toBe(contactsBefore)
	})

	it('skips a purchase that is gone, ownerless, or no longer valid', async () => {
		const { repository } = await checkoutRecorded()
		const skipped = async (source: PurchaseRecordedSource | null) =>
			(await rehomePurchaseRecordedToOwner({ repository, source, now: NOW })) as {
				reason?: string
			}

		expect((await skipped(null)).reason).toBe('purchase-not-found')
		expect((await skipped(movedTo('', 'x@example.test', { userId: null }))).reason).toBe('no-owner')
		expect(
			(await skipped(movedTo('user-owner', 'owner@example.test', { status: 'Refunded' })))
				.reason,
		).toBe('status-not-replayable')
	})

	it('maps to a directory purchase fact for the owner, with no amount', async () => {
		const { repository } = await checkoutRecorded()
		const owner = seedContact(repository, { email: 'owner@example.test' })
		await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', 'owner@example.test'),
			now: NOW,
		})

		const [fact] = factsOn(repository, owner.id)
		const events = mapDrovrShadowFact({ kind: 'contact-event', event: fact! })
		const directory = events.find(
			(e) => e.journeyId === DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
		)

		expect(directory?.type).toBe('purchase.recorded')
		expect(directory?.contactId).toBe(owner.id)
		expect(JSON.stringify(directory?.payload)).not.toMatch(/199|amount/i)
	})

	it('keeps the key shape the checkout writer uses for its own record', () => {
		expect(purchaseRecordedSemanticKey('P1')).toBe(
			'ai-hero:purchase.recorded:purchase:p1',
		)
		expect(purchaseRecordedOwnerSemanticKey('P1', 'U2')).toBe(
			'ai-hero:purchase.recorded:purchase:p1:owner:u2',
		)
	})
})

describe('transfer recipients are not newsletter signups', () => {
	const mapped = async (source: PurchaseRecordedSource, owner: boolean) => {
		const repository = new InMemorySubscriberMarketingRepository()
		const contact = seedContact(repository, { email: source.email! })
		const result = owner
			? await rehomePurchaseRecordedToOwner({ repository, source, now: NOW })
			: await writePurchaseRecordedContactEvents({ repository, rows: [source], now: NOW })
		expect('status' in result ? result.status : 'ok').not.toBe('skipped')
		const [fact] = factsOn(repository, contact.id)
		return mapDrovrShadowFact({ kind: 'contact-event', event: fact! })
	}
	// The shadow newsletter birth is the one 'contact.created' on the newsletter journey.
	const isBirth = (e: { journeyId: string; type: string }) =>
		e.type === 'contact.created' && e.journeyId.includes('newsletter')

	it('sends the purchase fact to every journey with via transfer, and no newsletter birth', async () => {
		const events = await mapped(movedTo('user-owner', 'owner@example.test'), true)
		const purchase = events.filter((e) => e.type === 'purchase.recorded')
		expect(purchase.length).toBeGreaterThanOrEqual(3)
		for (const e of purchase) expect(e.payload).toMatchObject({ via: 'transfer' })
		expect(events.filter((e) => !purchase.includes(e))).toEqual([])
	})

	it('leaves a normal checkout unchanged: no via, and the newsletter birth is still sent', async () => {
		const events = await mapped({ ...checkout, email: 'payer@example.test' }, false)
		const purchase = events.filter((e) => e.type === 'purchase.recorded')
		for (const e of purchase) expect(e.payload).not.toHaveProperty('via')
		const births = events.filter(isBirth)
		expect(births).toHaveLength(1)
		expect(births[0]).toMatchObject({ type: 'contact.created' })
	})

})

describe('the owner guard: a contact owned by another user is never written', () => {
	it('skips an email contact carrying a different userId and ensures the owner their own', async () => {
		const { repository } = await checkoutRecorded()
		const stranger = seedContact(repository, {
			email: 'owner@example.test',
			userId: 'user-someone-else',
		})

		const outcome = await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', 'owner@example.test'),
			now: NOW,
		})

		expect(outcome.status).toBe('written')
		expect(factsOn(repository, stranger.id)).toHaveLength(0)
		const owner = await repository.findContactByUserId('user-owner')
		expect(owner).toBeDefined()
		expect(owner!.id).not.toBe(stranger.id)
		expect(factsOn(repository, owner!.id)).toHaveLength(1)
	})

	it('dry run also never lists the other user\'s contact', async () => {
		const { repository } = await checkoutRecorded()
		const stranger = seedContact(repository, {
			email: 'owner@example.test',
			userId: 'user-someone-else',
		})

		const outcome = await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', 'owner@example.test'),
			dryRun: true,
			now: NOW,
		})

		expect(outcome).toEqual({ status: 'would-create' })
		expect(factsOn(repository, stranger.id)).toHaveLength(0)
	})

	it('still takes an email contact with no userId', async () => {
		const { repository } = await checkoutRecorded()
		const free = seedContact(repository, { email: 'owner@example.test' })

		const outcome = await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', 'owner@example.test'),
			now: NOW,
		})

		expect(outcome).toMatchObject({ status: 'written', contactIds: [free.id] })
	})

	it('treats a checkout fact on the owner email-only contact as recorded when there is no userId contact', async () => {
		const repository = new InMemorySubscriberMarketingRepository()
		const emailOnly = seedContact(repository, { email: 'owner@example.test' })
		const source = movedTo('user-owner', 'owner@example.test')
		await writePurchaseRecordedContactEvents({ repository, rows: [source], now: NOW })
		expect(factsOn(repository, emailOnly.id)).toHaveLength(1)

		const outcome = await rehomePurchaseRecordedToOwner({ repository, source, now: NOW })

		expect(outcome.status).not.toBe('written')
		expect(factsOn(repository, emailOnly.id)).toHaveLength(1)
	})

	it('writes the owner fact when a userId contact exists without it, even if the email-only contact holds the checkout fact', async () => {
		const repository = new InMemorySubscriberMarketingRepository()
		const emailOnly = seedContact(repository, { email: 'owner@example.test' })
		const source = movedTo('user-owner', 'owner@example.test')
		await writePurchaseRecordedContactEvents({ repository, rows: [source], now: NOW })
		const byUser = seedContact(repository, { email: 'uid@example.test', userId: 'user-owner' })

		const outcome = await rehomePurchaseRecordedToOwner({ repository, source, now: NOW })

		expect(outcome).toMatchObject({ status: 'written', contactIds: [byUser.id] })
		expect(emailOnly.id).not.toBe(byUser.id)
	})

	it.each([
		['the stored contact email is padded and mixed case', '  Owner@Example.COM ', 'owner@example.com'],
		['the owner email is padded and mixed case', 'owner@example.com', '  Owner@Example.COM '],
	])('covers a checkout fact on the email-only contact when %s', async (_name, stored, ownerEmail) => {
		const repository = new InMemorySubscriberMarketingRepository()
		const emailOnly = seedContact(repository, { email: 'owner@example.com' })
		await writePurchaseRecordedContactEvents({
			repository,
			rows: [movedTo('user-owner', 'owner@example.com')],
			now: NOW,
		})
		repository.contacts.get(emailOnly.id)!.email = stored
		const contactsBefore = repository.contacts.size

		const outcome = await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', ownerEmail),
			now: NOW,
		})

		expect(outcome).toMatchObject({ status: 'skipped', reason: 'already-recorded' })
		expect(repository.contacts.size).toBe(contactsBefore)
		expect(factsOn(repository, emailOnly.id)).toHaveLength(1)
	})

	it('apply creates no spare contact for an owner whose record already exists elsewhere', async () => {
		const { repository } = await checkoutRecorded()
		const old = seedContact(repository, { email: 'old@example.test' })
		await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', 'old@example.test'),
			now: NOW,
		})
		// The holder is no longer reachable by the owner's userId or email.
		const held = repository.contacts.get(old.id)!
		held.userId = 'user-someone-else'
		held.email = 'elsewhere@example.test'
		const contactsBefore = repository.contacts.size

		const outcome = await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', 'fresh@example.test'),
			now: NOW,
		})

		expect(outcome).toMatchObject({ status: 'skipped', reason: 'already-recorded' })
		expect(repository.contacts.size).toBe(contactsBefore)
	})

	it('prefers the userId contact over an email-only contact (the order the SQL mirrors)', async () => {
		const { repository } = await checkoutRecorded()
		const byUser = seedContact(repository, {
			email: 'other-address@example.test',
			userId: 'user-owner',
		})
		const byEmail = seedContact(repository, { email: 'owner@example.test' })

		const outcome = await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', 'owner@example.test'),
			now: NOW,
		})

		expect(outcome).toMatchObject({ status: 'written', contactIds: [byUser.id] })
		expect(factsOn(repository, byEmail.id)).toHaveLength(0)
	})

	it('ignores a contact reachable only by provider identity: the owner gets their own, so reconciler and writer agree', async () => {
		const { repository } = await checkoutRecorded()
		const owned = { ...checkout, purchaseId: 'purchase-synthetic-prov', userId: 'user-owner', email: 'owner@example.test' }
		await ensureBuyerContact({ repository, buyer: owned, now: NOW })
		const providerOnly = await repository.findContactByUserId('user-owner')
		// Make it provider-only: no userId, different email, the identity stays.
		Object.assign(providerOnly!, { userId: null, email: 'elsewhere@example.test' })
		await writePurchaseRecordedContactEvents({ repository, rows: [owned], now: NOW })
		expect(factsOn(repository, providerOnly!.id)).toHaveLength(1)

		const outcome = await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', 'owner@example.test', { purchaseId: owned.purchaseId }),
			now: NOW,
		})

		expect(outcome.status).toBe('written')
		const fresh = await repository.findContactByUserId('user-owner')
		expect(fresh!.id).not.toBe(providerOnly!.id)
		expect(factsOn(repository, fresh!.id)).toHaveLength(1)
	})

	it('two concurrent writes for an owner with no contact and a rejected provider identity: one contact, one fact', async () => {
		const { repository } = await checkoutRecorded()
		// (ai-hero, user-owner) already points at another user's contact.
		const holder = seedContact(repository, { email: 'holder@example.test', userId: 'user-holder' })
		repository.createProviderIdentity({
			provider: 'ai-hero',
			externalId: 'user-owner',
			contactId: holder.id,
			evidence: {},
			createdAt: NOW,
			updatedAt: NOW,
		} as never)
		const source = movedTo('user-owner', 'owner@example.test')

		await Promise.all([
			rehomePurchaseRecordedToOwner({ repository, source, now: NOW }),
			rehomePurchaseRecordedToOwner({ repository, source, now: NOW }),
		])

		// Every contact for this user or this email, not one lookup result:
		// a duplicate would show here.
		const owners = [...repository.contacts.values()].filter(
			(c) => c.userId === 'user-owner' || c.email === 'owner@example.test',
		)
		expect(owners).toHaveLength(1)
		expect(factsOn(repository, owners[0]!.id)).toHaveLength(1)
		expect(factsOn(repository, holder.id)).toHaveLength(0)
	})

	it('an owner-keyed fact on a contact that is no longer selected still counts as recorded', async () => {
		const { repository } = await checkoutRecorded()
		const old = seedContact(repository, { email: 'old@example.test' })
		await rehomePurchaseRecordedToOwner({ repository, source: movedTo('user-owner', 'old@example.test'), now: NOW })
		expect(factsOn(repository, old.id)).toHaveLength(1)
		// The owner now also has a userId contact the writer would prefer.
		seedContact(repository, { email: 'new@example.test', userId: 'user-owner' })

		const outcome = await rehomePurchaseRecordedToOwner({
			repository,
			source: movedTo('user-owner', 'old@example.test'),
			now: NOW,
		})

		expect(outcome).toMatchObject({ status: 'skipped', reason: 'already-recorded' })
	})
})
