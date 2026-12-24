import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FULL_PRICE_COUPON_REDEEMED_EVENT } from '@coursebuilder/core/events/commerce'

import {
	issuedRow,
	offerPayload,
} from '@/lib/subscriber-marketing/evergreen-offer-status.fixtures'

const mocks = vi.hoisted(() => ({
	createFunction: vi.fn(
		(config: unknown, trigger: unknown, handler: unknown) => ({
			config,
			trigger,
			handler,
		}),
	),
	findPurchase: vi.fn(),
	findUser: vi.fn(),
	selectCoupon: vi.fn(),
	write: vi.fn(),
	ensureBuyerContact: vi.fn(),
	requestBuyerProfileSync: vi.fn(),
	contactOwners: vi.fn(),
	settle: vi.fn(
		async (_purchaseId: string, _email: string, answer: unknown) => answer,
	),
	mark: vi.fn(),
	resolve: vi.fn(),
	deliver: vi.fn(),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/inngest/inngest.server', () => ({
	inngest: { createFunction: mocks.createFunction },
}))
vi.mock('@/db', () => ({
	db: {
		query: {
			purchases: { findFirst: mocks.findPurchase },
			users: { findFirst: mocks.findUser },
		},
		select: () => ({
			from: () => ({ where: () => ({ limit: mocks.selectCoupon }) }),
		}),
	},
}))
vi.mock('@/lib/subscriber-marketing/drizzle-capture-repository', () => ({
	DrizzleCaptureMarketingRepository: class {},
}))
vi.mock('@/lib/subscriber-marketing/buyer-profile-sync', () => ({
	requestBuyerProfileSync: mocks.requestBuyerProfileSync,
}))
vi.mock('@/lib/subscriber-marketing/lifecycle-contact-events', () => ({
	writePurchaseRecordedContactEvents: mocks.write,
	ensureBuyerContact: mocks.ensureBuyerContact,
}))
vi.mock('@/env.mjs', () => ({
	env: {
		get MARKETING_RESTRICTED_BATCH_PREFIXES() {
			return process.env.MARKETING_RESTRICTED_BATCH_PREFIXES
		},
		DROVR_SHADOW_INGEST_URL: 'https://drovr.test/events',
		DROVR_API_KEY_ORG_AIHERO: 'key',
	},
}))
vi.mock('@/lib/subscriber-marketing/purchase-address-sweep-marks', () => ({
	markAddressDeliverySafely: mocks.mark,
	settleAddressAnswer: mocks.settle,
}))
vi.mock('@/lib/subscriber-marketing/drovr-owner-address-drizzle', () => ({
	readContactOwners: mocks.contactOwners,
}))
vi.mock('@/lib/subscriber-marketing/drovr-purchase-resolve', () => ({
	RESOLVE_BEFORE_WRITE_TIMEOUT_MS: 3000,
	// The real one, without the waits.
	resolveBeforeWrite: async (lookup: () => Promise<unknown>) => {
		for (let tries = 0; tries < 2; tries += 1) {
			try {
				return await lookup()
			} catch {}
		}
		return lookup()
	},
	purchaseRecordedSourceOf: ({ id, createdAt, ...row }: any) => ({
		purchaseId: id,
		productId: row.productId,
		status: row.status,
		totalAmount: String(row.totalAmount),
		purchasedAt: createdAt,
	}),
	normalizeResolveEmail: (email: string) => email.trim().toLowerCase(),
	resolveDrovrContacts: mocks.resolve,
	deliverResolvedPurchaseEvents: mocks.deliver,
	drovrPurchaseRecordedEventsFor: (source: unknown, contactId: string) => [
		{ source, contactId },
	],
	emailLogHash: () => 'hash',
}))
vi.mock('@/lib/subscriber-marketing/drovr-shadow-emitter', () => ({
	DROVR_AUTHORITY_TENANT_ID: 'org-aihero',
	drovrApiKeyForTenant: () => 'key',
}))
vi.mock('@/server/logger', () => ({ log: mocks.log }))

import { capturePurchaseContactEvent } from './capture-purchase-contact-event'

type Registered = {
	handler: (input: Record<string, unknown>) => Promise<unknown>
}
const registered = capturePurchaseContactEvent as unknown as Registered

const step = { run: vi.fn(async (_id: string, work: () => unknown) => work()) }

function purchaseRow(couponId: string | null) {
	return {
		id: 'purch_1',
		userId: 'user-1',
		productId: 'product-ma254',
		status: 'Valid',
		totalAmount: 199,
		createdAt: new Date('2026-10-02T12:00:00.000Z'),
		couponId,
		redeemedBulkCouponId: null,
		bulkCouponId: null,
	}
}

async function run(name = 'commerce/new-purchase-created') {
	await registered.handler({
		event: {
			name,
			data: { purchaseId: 'purch_1' },
		},
		step,
	})
	return mocks.write.mock.calls[0]?.[0].rows[0]
}

afterEach(() => {
	vi.unstubAllEnvs()
})

beforeEach(() => {
	vi.clearAllMocks()
	vi.stubEnv('MARKETING_RESTRICTED_BATCH_PREFIXES', ' , acme- ,, example- , ')
	mocks.selectCoupon.mockResolvedValue([{ id: 'ppp-coupon', fields: {} }])
	mocks.findUser.mockResolvedValue({ email: 'buyer@example.com', name: null })
	mocks.write.mockResolvedValue({
		counts: { written: 1, skippedByReason: {} },
		decisions: [],
		written: [{ contactId: 'aih-1' }],
	})
	mocks.contactOwners.mockResolvedValue(new Map())
	mocks.resolve.mockResolvedValue(new Map())
	mocks.deliver.mockResolvedValue({ accepted: 1, rejected: 0 })
})

describe('capture purchase contact event (row 194)', () => {
	it('resolves or births the buyer Contact before writing the fact', async () => {
		mocks.findPurchase.mockResolvedValue(purchaseRow(null))
		await run()
		expect(mocks.ensureBuyerContact).toHaveBeenCalledWith({
			repository: expect.anything(),
			warn: mocks.log.warn,
			buyer: expect.objectContaining({
				userId: 'user-1',
				email: 'buyer@example.com',
			}),
		})
		expect(mocks.ensureBuyerContact.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.write.mock.invocationCallOrder[0]!,
		)
		expect(mocks.requestBuyerProfileSync).toHaveBeenCalledWith(
			await mocks.write.mock.results[0]?.value,
		)
		expect(mocks.write.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.requestBuyerProfileSync.mock.invocationCallOrder[0]!,
		)
	})

	it('names the contact the redeemed evergreen coupon was issued to', async () => {
		const { row, couponId } = await issuedRow(offerPayload())
		mocks.findPurchase.mockResolvedValue(purchaseRow(couponId))
		mocks.selectCoupon.mockResolvedValue([row])

		expect(await run()).toMatchObject({
			purchaseId: 'purch_1',
			userId: 'user-1',
			evergreenOffer: { couponId, contactId: 'contact-status-fixture' },
		})
		expect(step.run).toHaveBeenCalledWith(
			'load evergreen coupon',
			expect.any(Function),
		)
	})

	it('falls back to the buyer, and says so, when the coupon cannot be read', async () => {
		const couponId = `eoj-coupon:${'d'.repeat(64)}`
		mocks.findPurchase.mockResolvedValue(purchaseRow(couponId))
		mocks.selectCoupon.mockResolvedValue([])

		const source = await run()
		expect(source).not.toHaveProperty('evergreenOffer')
		expect(mocks.log.warn).toHaveBeenCalledWith(
			'contact_event.purchase_recorded.evergreen_coupon_refused',
			{
				purchaseId: 'purch_1',
				couponId: 'eoj-coupon:dddddddddddd',
				reason: 'coupon-missing',
			},
		)
	})

	it('asks the writer to re-dispatch a record a dead attempt left behind (row 194b)', async () => {
		mocks.findPurchase.mockResolvedValue(purchaseRow('ppp-coupon'))

		await run()

		expect(mocks.write).toHaveBeenCalledWith(
			expect.objectContaining({ redispatchDuplicates: true }),
		)
	})

	it('reads no coupon for an ordinary purchase', async () => {
		mocks.findPurchase.mockResolvedValue(purchaseRow(null))

		expect(await run()).not.toHaveProperty('evergreenOffer')
		expect(mocks.selectCoupon).not.toHaveBeenCalled()
	})

	it.each([
		['acme-seventh-batch', 'couponId', true],
		['example-another-product', 'redeemedBulkCouponId', true],
		['not-acme-batch', 'couponId', false],
		['acme', 'couponId', false],
		['Acme-case-sensitive', 'couponId', false],
		['acme-issued-not-claimed', 'bulkCouponId', false],
		[null, null, false],
	] as const)(
		'preserves purchase facts and gates only newsletter entry for %s on %s',
		async (batch, column, restricted) => {
			const { buildPurchaseRecordedEvent } = await vi.importActual<
				typeof import('@/lib/subscriber-marketing/lifecycle-contact-events')
			>('@/lib/subscriber-marketing/lifecycle-contact-events')
			const { mapDrovrShadowFact } = await vi.importActual<
				typeof import('@/lib/subscriber-marketing/drovr-shadow-emitter')
			>('@/lib/subscriber-marketing/drovr-shadow-emitter')
			const purchase = purchaseRow(null)
			mocks.findPurchase.mockResolvedValue(
				column ? { ...purchase, [column]: 'opaque' } : purchase,
			)
			mocks.selectCoupon.mockResolvedValue([{ id: 'opaque', fields: { batch } }])
			mocks.findUser.mockResolvedValue({ email: 'learner@example.test', name: null })
			const source = await run(
				column && column !== 'bulkCouponId'
					? FULL_PRICE_COUPON_REDEEMED_EVENT
					: undefined,
			)
			const fact = buildPurchaseRecordedEvent(source, {
				source: 'ai-hero',
				strength: 'strong',
				userId: 'user-1',
			})
			const events = mapDrovrShadowFact({
				kind: 'contact-event',
				event: {
					...fact,
					id: 'event',
					contactId: 'contact',
					providerIdentityId: 'identity',
					createdAt: source.purchasedAt,
				},
			})
			expect(
				events
					.filter((event) => event.type === 'purchase.recorded')
					.map((event) => event.journeyId),
			).toEqual([
				'value-path-skills-course',
				'crash-course-evergreen-offer',
				'contact-directory',
			])
			expect(
				events
					.filter((event) => event.type === 'contact.created')
					.map((event) => event.journeyId),
			).toEqual(restricted ? [] : ['shadow-newsletter'])
		},
	)

	it.each([undefined, '', '  , ,,, '])(
		'logs missing production prefixes (%s) without delaying the buyer fact',
		async (prefixes) => {
			vi.stubEnv('VERCEL_ENV', 'production')
			if (prefixes === undefined) delete process.env.MARKETING_RESTRICTED_BATCH_PREFIXES
			else vi.stubEnv('MARKETING_RESTRICTED_BATCH_PREFIXES', prefixes)
			mocks.findPurchase.mockResolvedValue(purchaseRow('opaque'))
			mocks.log.error.mockRejectedValueOnce(new Error('logger offline'))
			expect(await run(FULL_PRICE_COUPON_REDEEMED_EVENT)).not.toHaveProperty(
				'suppressNewsletterBirth',
			)
			expect(mocks.log.error).toHaveBeenCalledWith(
				'marketing.restricted_batches_unconfigured',
				{ purchaseId: 'purch_1' },
			)
			expect(mocks.selectCoupon).not.toHaveBeenCalled()
		},
	)

	it('withholds only newsletter entry when the claimed coupon is missing', async () => {
		mocks.findPurchase.mockResolvedValue(purchaseRow('missing'))
		mocks.selectCoupon.mockResolvedValue([])
		expect(await run(FULL_PRICE_COUPON_REDEEMED_EVENT)).toMatchObject({
			purchaseId: 'purch_1',
			suppressNewsletterBirth: true,
		})
	})

	describe('buyer with no ai-hero contact', () => {
		const noContact = {
			counts: { written: 0, skippedByReason: { 'no-existing-contact': 1 } },
			decisions: [],
			written: [],
		}
		const runResult = async () =>
			registered.handler({
				event: {
					name: 'commerce/new-purchase-created',
					data: { purchaseId: 'purch_1' },
				},
				step,
			})

		beforeEach(() => {
			mocks.findPurchase.mockResolvedValue(purchaseRow('ppp-coupon'))
			mocks.write.mockResolvedValue(noContact)
			mocks.deliver.mockResolvedValue({ accepted: 1, rejected: 0 })
		})

		it('falls back to drovr after the local writer skips a dangling identity', async () => {
			mocks.write.mockResolvedValue({
				counts: {
					written: 0,
					skippedByReason: { 'dangling-provider-identity': 1 },
				},
				decisions: [],
				written: [],
			})
			mocks.resolve.mockResolvedValue(
				new Map([
					['buyer@example.com', { status: 'resolved', contactId: 'drv-1' }],
				]),
			)
			await expect(runResult()).resolves.toMatchObject({
				status: 'drovr-resolved',
			})
			expect(mocks.deliver).toHaveBeenCalledTimes(1)
		})

		it('sends the purchase to the contact drovr resolves', async () => {
			mocks.resolve.mockResolvedValue(
				new Map([
					['buyer@example.com', { status: 'resolved', contactId: 'drv-1' }],
				]),
			)

			expect(await runResult()).toMatchObject({ status: 'drovr-resolved' })
			expect(mocks.deliver).toHaveBeenCalledTimes(1)
			expect(mocks.log.info).toHaveBeenCalledWith(
				'contact_event.purchase_recorded.drovr_resolved',
				expect.objectContaining({ emailHash: 'hash' }),
			)
		})

		it('logs a hash and stops when drovr has no such contact', async () => {
			mocks.resolve.mockResolvedValue(
				new Map([['buyer@example.com', { status: 'missing' }]]),
			)

			expect(await runResult()).toMatchObject({ status: 'drovr-missing' })
			expect(mocks.deliver).not.toHaveBeenCalled()
			expect(mocks.log.info).toHaveBeenCalledWith(
				'contact_event.purchase_recorded.drovr_missing',
				{ purchaseId: 'purch_1', emailHash: 'hash' },
			)
		})

		it('logs a conflict with a hash and emits nothing', async () => {
			mocks.resolve.mockResolvedValue(
				new Map([['buyer@example.com', { status: 'conflict' }]]),
			)

			expect(await runResult()).toMatchObject({ status: 'drovr-conflict' })
			expect(mocks.deliver).not.toHaveBeenCalled()
			expect(mocks.log.warn).toHaveBeenCalledWith(
				'contact_event.purchase_recorded.drovr_conflict',
				{ purchaseId: 'purch_1', emailHash: 'hash' },
			)
		})

		it('throws when drovr is unavailable so the step retries', async () => {
			mocks.resolve.mockRejectedValue(new Error('unavailable'))

			await expect(runResult()).rejects.toThrow('unavailable')
			expect(mocks.deliver).not.toHaveBeenCalled()
		})
	})

	describe('drovr has its own contact at the buyer address', () => {
		const runResult = () =>
			registered.handler({
				event: {
					name: 'commerce/new-purchase-created',
					data: { purchaseId: 'purch_1' },
				},
				step,
			})
		const resolvesTo = (answer: Record<string, unknown>) =>
			mocks.resolve.mockResolvedValue(new Map([['buyer@example.com', answer]]))

		beforeEach(() => {
			mocks.findPurchase.mockResolvedValue(purchaseRow(null))
		})

		it('tells that contact too, though the purchase is on a new ai-hero contact', async () => {
			resolvesTo({ status: 'resolved', contactId: 'contact-minted' })

			expect(await runResult()).toMatchObject({ status: 'written' })
			expect(mocks.deliver).toHaveBeenCalledTimes(1)
			expect(mocks.deliver.mock.calls[0]?.[0].events).toEqual([
				expect.objectContaining({ contactId: 'contact-minted' }),
			])
			expect(mocks.mark).toHaveBeenCalledWith(
				'ai-hero:purchase:purch_1',
				'contact-minted',
			)
		})

		it('asks drovr before the write creates a second contact there', async () => {
			resolvesTo({ status: 'resolved', contactId: 'contact-minted' })

			await runResult()

			expect(mocks.resolve).toHaveBeenCalledTimes(1)
			// Left for the included grant before the second contact exists.
			expect(mocks.settle).toHaveBeenCalledWith(
				'purch_1',
				'buyer@example.com',
				{ status: 'resolved', contactId: 'contact-minted' },
			)
			expect(mocks.settle.mock.invocationCallOrder[0]).toBeLessThan(
				mocks.ensureBuyerContact.mock.invocationCallOrder[0]!,
			)
			expect(mocks.resolve.mock.invocationCallOrder[0]).toBeLessThan(
				mocks.ensureBuyerContact.mock.invocationCallOrder[0]!,
			)
		})

		it('tries a drovr blip again before the write, so the write cannot make it a conflict', async () => {
			// drovr as it is: our write puts a second contact at the address.
			let conflict = false
			mocks.ensureBuyerContact.mockImplementationOnce(async () => {
				conflict = true
			})
			let blips = 2
			mocks.resolve.mockImplementation(async () => {
				if (blips-- > 0) throw new Error('drovr down')
				return new Map([
					[
						'buyer@example.com',
						conflict
							? { status: 'conflict' }
							: { status: 'resolved', contactId: 'contact-minted' },
					],
				])
			})
			expect(await runResult()).toMatchObject({ status: 'written' })
			expect(mocks.deliver.mock.calls[0]?.[0].events).toEqual([
				expect.objectContaining({ contactId: 'contact-minted' }),
			])
		})

		it('down until after the write, then conflict: recorded here, posted nowhere, and said', async () => {
			let written = false
			mocks.ensureBuyerContact.mockImplementationOnce(async () => {
				written = true
			})
			mocks.resolve.mockImplementation(async () => {
				if (!written) throw new Error('drovr down')
				return new Map([['buyer@example.com', { status: 'conflict' }]])
			})
			expect(await runResult()).toMatchObject({ status: 'written' })
			expect(mocks.deliver).not.toHaveBeenCalled()
			expect(mocks.log.warn).toHaveBeenCalledWith(
				'contact_event.purchase_recorded.drovr_conflict',
				expect.anything(),
			)
		})

		it('reuses the contact the grant found when the grant ran first', async () => {
			resolvesTo({ status: 'conflict' })
			mocks.settle.mockResolvedValueOnce({
				status: 'resolved',
				contactId: 'contact-minted',
			})
			await runResult()
			expect(mocks.deliver.mock.calls[0]?.[0].events).toEqual([
				expect.objectContaining({ contactId: 'contact-minted' }),
			])
		})

		it('sends nothing twice when that contact is the one written', async () => {
			resolvesTo({ status: 'resolved', contactId: 'aih-1' })

			expect(await runResult()).toMatchObject({ status: 'written' })
			expect(mocks.deliver).not.toHaveBeenCalled()
		})

		it('never takes a contact linked to another user', async () => {
			resolvesTo({ status: 'resolved', contactId: 'aih-9' })
			mocks.contactOwners.mockResolvedValue(new Map([['aih-9', 'user-9']]))

			expect(await runResult()).toMatchObject({ status: 'written' })
			expect(mocks.deliver).not.toHaveBeenCalled()
			expect(mocks.log.warn).toHaveBeenCalledWith(
				'contact_event.purchase_recorded.drovr_other_owner',
				{ purchaseId: 'purch_1', emailHash: 'hash' },
			)
		})

		it('keeps the local record and does not fail when drovr is down', async () => {
			mocks.resolve.mockRejectedValue(new Error('unavailable'))

			expect(await runResult()).toMatchObject({ status: 'written' })
			expect(mocks.write).toHaveBeenCalledTimes(1)
			expect(mocks.log.warn).toHaveBeenCalledWith(
				'contact_event.purchase_recorded.drovr_deferred',
				{ purchaseId: 'purch_1', emailHash: 'hash' },
			)
		})

		it('logs nothing for the usual buyer drovr does not know', async () => {
			resolvesTo({ status: 'missing' })

			expect(await runResult()).toMatchObject({ status: 'written' })
			expect(mocks.log.info).toHaveBeenCalledTimes(1)
			expect(mocks.log.warn).not.toHaveBeenCalled()
		})
	})
})
