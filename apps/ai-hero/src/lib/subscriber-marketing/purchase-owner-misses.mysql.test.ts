import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/mysql2'
import mysql from 'mysql2/promise'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { DbExecutor } from '@/db/client'
import { preserveQueryResultShape } from '@/db/mysql-query-client'
import * as schema from '@/db/schema'
import {
	createDisposableDatabaseName,
	validateMySqlIntegrationServerUrl,
} from '../team-purchase-mysql-test-guard'
import { DrizzleCaptureMarketingRepository } from './drizzle-capture-repository'
import { rehomePurchaseRecordedToOwner } from './purchase-owner-rehome'
import { loadPurchaseOwnerSource } from './purchase-owner-rehome-source'
import { buildPurchaseRecordedEvent } from './lifecycle-contact-events'
import { findPurchasesMissingOwnerFact } from './purchase-owner-misses'

vi.mock('./drovr-shadow-dispatch', () => ({
	dispatchDrovrShadowFactAwaited: vi.fn(async () => undefined),
	dispatchDrovrShadowFactSafely: vi.fn(async () => undefined),
}))

const serverUrl = process.env.AIH_EVERGREEN_JOURNEY_MYSQL_TEST_SERVER_URL
const makeDb = (pool: mysql.Pool) =>
	drizzle(preserveQueryResultShape(pool), { schema, mode: 'default' })
const run = promisify(execFile)

const NOW = new Date('2026-12-10T12:00:00.000Z')
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000)
const daysAgo = (d: number) => minutesAgo(d * 1440)

describe.skipIf(!serverUrl)('purchases missing the owner fact, on MySQL', () => {
	const database = createDisposableDatabaseName()
	let server: mysql.Pool | undefined
	let pool: mysql.Pool | undefined
	let db: ReturnType<typeof makeDb>

	beforeAll(async () => {
		const url = validateMySqlIntegrationServerUrl(serverUrl!)
		server = mysql.createPool(url.toString())
		await server.query(`CREATE DATABASE \`${database}\``)
		url.pathname = `/${database}`
		await run(process.execPath, ['scripts/test-mysql-schema.mjs', url.toString()])
		pool = mysql.createPool({ uri: url.toString(), timezone: 'Z' })
		db = makeDb(pool)
	}, 60_000)

	afterAll(async () => {
		try {
			await pool?.end()
			await server?.query(`DROP DATABASE IF EXISTS \`${database}\``)
		} finally {
			await server?.end()
		}
	})

	const missing = async () =>
		(await findPurchasesMissingOwnerFact(db as unknown as DbExecutor, { now: NOW })).map(
			(miss) => miss.purchaseId,
		)

	/** A purchase owned by a user whose contact is matched by `match`. */
	async function seed(
		suffix: string,
		opts: {
			createdAt: Date
			status?: string
			match: 'userId' | 'email'
			recordedOn?: 'owner' | 'someone-else' | 'none'
		},
	) {
		const userId = `user-${suffix}`
		const email = `${suffix}@example.test`
		const purchaseId = `purchase-${suffix}`
		await db.insert(schema.users).values({ id: userId, email })
		await db.insert(schema.contact).values([
			{ id: `owner-${suffix}`, userId: opts.match === 'userId' ? userId : null, email },
			{ id: `payer-${suffix}`, userId: `payer-user-${suffix}`, email: `payer-${email}` },
		])
		await db.insert(schema.purchases).values({
			id: purchaseId,
			productId: 'fixture-product',
			userId,
			status: (opts.status ?? 'Valid') as 'Valid',
			totalAmount: '10',
			createdAt: opts.createdAt,
		})
		const where = opts.recordedOn ?? 'none'
		if (where !== 'none') {
			const fact = buildPurchaseRecordedEvent(
				{
					purchaseId,
					status: 'Valid',
					productId: 'fixture-product',
					totalAmount: '10',
					purchasedAt: opts.createdAt.toISOString(),
				},
				{ source: 'ai-hero', strength: 'strong' },
				where === 'owner' ? { ownerUserId: userId } : {},
			)
			const contactId = where === 'owner' ? `owner-${suffix}` : `payer-${suffix}`
			await db.insert(schema.providerIdentity).values({
				id: `identity-${suffix}`,
				contactId,
				provider: 'ai-hero',
				externalId: `ext-${suffix}`,
				evidence: {},
			})
			await db.insert(schema.contactEvent).values({
				...fact,
				id: `event-${suffix}`,
				contactId,
				providerIdentityId: `identity-${suffix}`,
				occurredAt: opts.createdAt,
				createdAt: opts.createdAt,
			} as never)
		}
		return purchaseId
	}

	it('finds a miss, ignores a re-homed purchase, and ignores out-of-window purchases', async () => {
		const missByUser = await seed('miss-user', { createdAt: daysAgo(2), match: 'userId', recordedOn: 'someone-else' })
		const missByEmail = await seed('miss-email', { createdAt: daysAgo(3), match: 'email', recordedOn: 'someone-else' })
		const noEvent = await seed('miss-none', { createdAt: daysAgo(1), match: 'userId' })
		await seed('rehomed', { createdAt: daysAgo(2), match: 'userId', recordedOn: 'owner' })
		await seed('checkout-on-owner', { createdAt: daysAgo(2), match: 'email', recordedOn: 'owner' })
		await seed('too-new', { createdAt: minutesAgo(5), match: 'userId' })
		await seed('too-old', { createdAt: daysAgo(30), match: 'userId' })
		await seed('refunded', { createdAt: daysAgo(2), match: 'userId', status: 'Refunded' })

		const found = await missing()

		expect(new Set(found)).toEqual(new Set([missByUser, missByEmail, noEvent]))
	})

	/** Owner with an email-only contact (and optionally a userId contact) holding the checkout fact. */
	async function seedEmailOnly(
		suffix: string,
		opts: { factEmail?: string; ownerEmail?: string; withUserIdContact?: boolean; buyerKey?: boolean },
	) {
		const userId = `user-${suffix}`
		const email = `${suffix}@example.test`
		const purchaseId = `purchase-${suffix}`
		const createdAt = daysAgo(2)
		await db.insert(schema.users).values({ id: userId, email: opts.ownerEmail ?? email })
		await db.insert(schema.contact).values({
			id: `emailonly-${suffix}`,
			userId: null,
			email: opts.factEmail ?? email,
		})
		if (opts.withUserIdContact) {
			await db.insert(schema.contact).values({ id: `uid-${suffix}`, userId, email: `uid-${email}` })
		}
		await db.insert(schema.purchases).values({
			id: purchaseId,
			productId: 'fixture-product',
			userId,
			status: 'Valid' as 'Valid',
			totalAmount: '10',
			createdAt,
		})
		await db.insert(schema.providerIdentity).values({
			id: `identity-${suffix}`,
			contactId: `emailonly-${suffix}`,
			provider: 'ai-hero',
			externalId: `ext-${suffix}`,
			evidence: {},
		})
		const fact = buildPurchaseRecordedEvent(
			{
				purchaseId,
				status: 'Valid',
				productId: 'fixture-product',
				totalAmount: '10',
				purchasedAt: createdAt.toISOString(),
			},
			{ source: 'ai-hero', strength: 'strong' },
			{},
		)
		await db.insert(schema.contactEvent).values({
			...fact,
			...(opts.buyerKey
				? { semanticIdempotencyKey: `${fact.semanticIdempotencyKey}:buyer` }
				: {}),
			id: `event-${suffix}`,
			contactId: `emailonly-${suffix}`,
			providerIdentityId: `identity-${suffix}`,
			occurredAt: createdAt,
			createdAt,
		} as never)
		return purchaseId
	}

	it('counts a checkout fact on the owner email-only contact only when there is no userId contact', async () => {
		const covered = await seedEmailOnly('eo-covered', {})
		const withUserId = await seedEmailOnly('eo-userid', { withUserIdContact: true })
		const otherEmail = await seedEmailOnly('eo-other', { factEmail: 'someone-else@example.test' })

		const found = await missing()

		expect(found).not.toContain(covered)
		expect(found).toContain(withUserId)
		expect(found).toContain(otherEmail)
	})

	it('counts the :buyer copy on the email-only contact too, under the same conditions', async () => {
		const covered = await seedEmailOnly('eo-buyer', { buyerKey: true })
		const withUserId = await seedEmailOnly('eo-buyer-uid', { buyerKey: true, withUserIdContact: true })
		const otherEmail = await seedEmailOnly('eo-buyer-other', {
			buyerKey: true,
			factEmail: 'someone-else@example.test',
		})

		const found = await missing()

		expect(found).not.toContain(covered)
		expect(found).toContain(withUserId)
		expect(found).toContain(otherEmail)
	})

	it.each([
		['the base key', false],
		['the :buyer key', true],
	])(
		'normalizes both emails on %s: a padded mixed-case contact email covers a lowercase owner email, and the reverse',
		async (name, buyerKey) => {
			const tag = buyerKey ? 'buyer' : 'base'
			const storedPadded = await seedEmailOnly(`eo-padded-${tag}`, {
				buyerKey,
				factEmail: `  EO-Padded-${tag}@Example.TEST `,
			})
			const ownerPadded = await seedEmailOnly(`eo-ownerpad-${tag}`, {
				buyerKey,
				ownerEmail: `  EO-OwnerPad-${tag}@Example.TEST `,
				factEmail: `eo-ownerpad-${tag}@example.test`,
			})

			const found = await missing()

			expect(found, name).not.toContain(storedPadded)
			expect(found, name).not.toContain(ownerPadded)
		},
	)

	it('does not treat a longer purchase id as a record of a shorter one', async () => {
		const shortId = await seed('p1', { createdAt: daysAgo(2), match: 'userId' })
		await seed('p1-longer', { createdAt: daysAgo(2), match: 'userId', recordedOn: 'owner' })

		const found = await missing()

		expect(found).toContain(shortId)
	})

	/** A bare purchase.recorded row with the given key on a contact. */
	async function recordOn(contactId: string, key: string, tag: string) {
		await db.insert(schema.providerIdentity).values({
			id: `identity-${tag}`,
			contactId,
			provider: 'ai-hero',
			externalId: `ext-${tag}`,
			evidence: {},
		})
		const fact = buildPurchaseRecordedEvent(
			{
				purchaseId: 'x',
				status: 'Valid',
				productId: 'fixture-product',
				totalAmount: '10',
				purchasedAt: daysAgo(2).toISOString(),
			},
			{ source: 'ai-hero', strength: 'strong' },
		)
		await db.insert(schema.contactEvent).values({
			...fact,
			id: `event-${tag}`,
			contactId,
			providerIdentityId: `identity-${tag}`,
			semanticIdempotencyKey: key,
			occurredAt: daysAgo(2),
			createdAt: daysAgo(2),
		} as never)
	}

	it('is still a miss when only a separate email-only contact holds the fact', async () => {
		// The owner has a userId contact (no fact) AND a NULL-userId contact with
		// their email that holds the fact. The writer resolves the userId contact.
		const id = await seed('conflict', { createdAt: daysAgo(2), match: 'userId' })
		await db.insert(schema.contact).values({
			id: 'email-only-conflict',
			userId: null,
			email: 'conflict@example.test',
		})
		await recordOn('email-only-conflict', `ai-hero:purchase.recorded:purchase:${id}`, 'conflict')

		const found = await missing()

		expect(found).toContain(id)
	})

	it('a longer id on the SAME contact is not a record of the shorter id', async () => {
		const shortId = await seed('same', { createdAt: daysAgo(2), match: 'userId' })
		await recordOn('owner-same', `ai-hero:purchase.recorded:purchase:${shortId}2`, 'same-long')

		const found = await missing()

		expect(found).toContain(shortId)
	})

	it('treats % and _ in an id as plain characters', async () => {
		const userId = 'user-wild'
		await db.insert(schema.users).values({ id: userId, email: 'wild@example.test' })
		await db.insert(schema.contact).values({ id: 'owner-wild', userId, email: 'wild@example.test' })
		await db.insert(schema.purchases).values({
			id: 'wild_1', productId: 'fixture-product', userId, status: 'Valid',
			totalAmount: '10', createdAt: daysAgo(2),
		})
		// 'wildX1' would match the unescaped pattern 'wild_1:%' via the wildcard.
		await recordOn('owner-wild', 'ai-hero:purchase.recorded:purchase:wildx1:owner:user-wild', 'wild')

		const found = await missing()

		expect(found).toContain('wild_1')
	})

	it('treats % in an id as a plain character: a wildcard match on the SAME contact must not hide a miss', async () => {
		const userId = 'user-pct'
		await db.insert(schema.users).values({ id: userId, email: 'pct@example.test' })
		await db.insert(schema.contact).values({ id: 'owner-pct', userId, email: 'pct@example.test' })
		for (const id of ['wild%1', 'wildzzz1']) {
			await db.insert(schema.purchases).values({
				id, productId: 'fixture-product', userId, status: 'Valid',
				totalAmount: '10', createdAt: daysAgo(2),
			})
		}
		// Only 'wildzzz1' is recorded, on the owner's contact. Unescaped, the
		// pattern 'wild%1:%' matches that key and hides 'wild%1'.
		await recordOn('owner-pct', 'ai-hero:purchase.recorded:purchase:wildzzz1:owner:user-pct', 'pct')

		const found = await missing()

		expect(found).toContain('wild%1')
		expect(found).not.toContain('wildzzz1')
	})

	it('treats ! (the ESCAPE character) in an id as itself', async () => {
		const userId = 'user-bang'
		await db.insert(schema.users).values({ id: userId, email: 'bang@example.test' })
		await db.insert(schema.contact).values({ id: 'owner-bang', userId, email: 'bang@example.test' })
		await db.insert(schema.purchases).values({
			id: 'bang!1', productId: 'fixture-product', userId, status: 'Valid',
			totalAmount: '10', createdAt: daysAgo(2),
		})
		await recordOn('owner-bang', 'ai-hero:purchase.recorded:purchase:bang!1:owner:user-bang', 'bang')

		const found = await missing()

		expect(found).not.toContain('bang!1')
	})

	it('a fact held only by a provider-identity contact is a miss to the reconciler AND the writer', async () => {
		const repository = new DrizzleCaptureMarketingRepository(db)
		const userId = 'user-provonly'
		await db.insert(schema.users).values({ id: userId, email: 'provonly@example.test' })
		// The owner is reachable only via an ai-hero identity on a contact with
		// no userId and a different email.
		await db.insert(schema.contact).values({ id: 'prov-contact', userId: null, email: 'elsewhere@example.test' })
		await db.insert(schema.providerIdentity).values({
			id: 'prov-identity', contactId: 'prov-contact', provider: 'ai-hero', externalId: userId, evidence: {},
		})
		await db.insert(schema.purchases).values({
			id: 'purchase-provonly', productId: 'fixture-product', userId, status: 'Valid',
			totalAmount: '10', createdAt: daysAgo(2),
		})
		await recordOn('prov-contact', 'ai-hero:purchase.recorded:purchase:purchase-provonly', 'provonly')
		expect(await missing()).toContain('purchase-provonly')

		const outcome = await rehomePurchaseRecordedToOwner({
			repository,
			source: await loadPurchaseOwnerSource(db as unknown as DbExecutor, 'purchase-provonly'),
		})

		expect(outcome.status).toBe('written')
		expect(await missing()).not.toContain('purchase-provonly')
		const owned = await db.select().from(schema.contact).where(eq(schema.contact.userId, userId))
		expect(owned).toHaveLength(1)
		expect(owned[0]!.id).not.toBe('prov-contact')
	})

	it('never writes onto a contact owned by another user, and the owner gets their own', async () => {
		const repository = new DrizzleCaptureMarketingRepository(db)
		const userId = 'user-guard'
		await db.insert(schema.users).values({ id: userId, email: 'guard@example.test' })
		await db.insert(schema.contact).values({ id: 'stranger-guard', userId: 'user-stranger', email: 'guard@example.test' })
		await db.insert(schema.purchases).values({
			id: 'purchase-guard', productId: 'fixture-product', userId, status: 'Valid',
			totalAmount: '10', createdAt: daysAgo(2),
		})

		await rehomePurchaseRecordedToOwner({
			repository,
			source: await loadPurchaseOwnerSource(db as unknown as DbExecutor, 'purchase-guard'),
		})

		const onStranger = await db.select().from(schema.contactEvent).where(eq(schema.contactEvent.contactId, 'stranger-guard'))
		expect(onStranger).toHaveLength(0)
		const owner = await db.select().from(schema.contact).where(eq(schema.contact.userId, userId))
		expect(owner).toHaveLength(1)
	})

	it('two parallel writers for the same (purchase, owner) leave exactly one fact', async () => {
		const repository = new DrizzleCaptureMarketingRepository(db)
		const id = await seed('parallel', { createdAt: daysAgo(2), match: 'userId', recordedOn: 'someone-else' })
		const attempt = async () =>
			rehomePurchaseRecordedToOwner({ repository, source: await loadPurchaseOwnerSource(db as unknown as DbExecutor, id) })

		await Promise.all([attempt(), attempt()])

		const rows = await db.select().from(schema.contactEvent).where(
			eq(schema.contactEvent.semanticIdempotencyKey, `ai-hero:purchase.recorded:purchase:${id}:owner:user-parallel`),
		)
		expect(rows).toHaveLength(1)
	})

	it('two writers racing to ensure a contact that does not exist leave one contact and one fact', async () => {
		const repository = new DrizzleCaptureMarketingRepository(db)
		const userId = 'user-race'
		await db.insert(schema.users).values({ id: userId, email: 'race@example.test' })
		await db.insert(schema.purchases).values({
			id: 'purchase-race', productId: 'fixture-product', userId, status: 'Valid',
			totalAmount: '10', createdAt: daysAgo(2),
		})
		const attempt = async () =>
			rehomePurchaseRecordedToOwner({
				repository,
				source: await loadPurchaseOwnerSource(db as unknown as DbExecutor, 'purchase-race'),
			})

		await Promise.allSettled([attempt(), attempt()])

		const contacts = await db.select().from(schema.contact).where(eq(schema.contact.userId, userId))
		expect(contacts).toHaveLength(1)
		const facts = await db.select().from(schema.contactEvent).where(
			eq(schema.contactEvent.semanticIdempotencyKey, 'ai-hero:purchase.recorded:purchase:purchase-race:owner:user-race'),
		)
		expect(facts).toHaveLength(1)
	})

	it('an owner-keyed fact on a contact the writer no longer selects still covers the purchase', async () => {
		const id = await seed('stale-owner', { createdAt: daysAgo(2), match: 'userId', recordedOn: 'someone-else' })
		await db.insert(schema.contact).values({ id: 'unrelated-stale', userId: null, email: 'unrelated-stale@example.test' })
		await recordOn('unrelated-stale', `ai-hero:purchase.recorded:purchase:${id}:owner:user-stale-owner`, 'stale')

		expect(await missing()).not.toContain(id)
	})

	it('with two contacts for one userId, the checkout fact on either covers the purchase', async () => {
		const id = await seed('two-contacts', { createdAt: daysAgo(2), match: 'userId' })
		await db.insert(schema.contact).values({ id: 'second-two', userId: 'user-two-contacts', email: 'second-two@example.test' })
		await recordOn('second-two', `ai-hero:purchase.recorded:purchase:${id}`, 'two')

		expect(await missing()).not.toContain(id)
	})

	it('an owner key for a DIFFERENT owner does not cover the current owner', async () => {
		const id = await seed('other-owner', { createdAt: daysAgo(2), match: 'userId' })
		await recordOn('owner-other-owner', `ai-hero:purchase.recorded:purchase:${id}:owner:user-someone-before`, 'other')

		expect(await missing()).toContain(id)
	})

	it('two concurrent writes for an owner with no contact and a rejected provider identity leave one contact and one fact', async () => {
		const repository = new DrizzleCaptureMarketingRepository(db)
		const userId = 'user-rejected'
		await db.insert(schema.users).values({ id: userId, email: 'rejected@example.test' })
		await db.insert(schema.contact).values({ id: 'holder-rejected', userId: 'user-holder', email: 'holder@example.test' })
		await db.insert(schema.providerIdentity).values({
			id: 'rejected-identity', contactId: 'holder-rejected', provider: 'ai-hero', externalId: userId, evidence: {},
		})
		await db.insert(schema.purchases).values({
			id: 'purchase-rejected', productId: 'fixture-product', userId, status: 'Valid',
			totalAmount: '10', createdAt: daysAgo(2),
		})
		const attempt = async () =>
			rehomePurchaseRecordedToOwner({
				repository,
				source: await loadPurchaseOwnerSource(db as unknown as DbExecutor, 'purchase-rejected'),
			})

		await Promise.all([attempt(), attempt()])

		const contacts = await db.select().from(schema.contact).where(eq(schema.contact.userId, userId))
		expect(contacts).toHaveLength(1)
		const facts = await db.select().from(schema.contactEvent).where(
			eq(schema.contactEvent.semanticIdempotencyKey, 'ai-hero:purchase.recorded:purchase:purchase-rejected:owner:user-rejected'),
		)
		expect(facts).toHaveLength(1)
	})

	it('a run that repairs everything is followed by a run that returns nothing', async () => {
		const repository = new DrizzleCaptureMarketingRepository(db)
		const first = await missing()
		expect(first.length).toBeGreaterThan(0)

		for (const id of first) {
			const outcome = await rehomePurchaseRecordedToOwner({
				repository,
				source: await loadPurchaseOwnerSource(db as unknown as DbExecutor, id),
			})
			expect(outcome.status).toBe('written')
		}

		expect(await missing()).toEqual([])
	})
})
