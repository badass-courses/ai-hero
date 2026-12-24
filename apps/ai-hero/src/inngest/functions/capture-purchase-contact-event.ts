import { db } from '@/db'
import {
	coupon as couponTable,
	purchases as purchasesTable,
	users as usersTable,
} from '@/db/schema'
import { inngest } from '@/inngest/inngest.server'
import { env } from '@/env.mjs'
import { isProductionDeployment } from '@/lib/preview-deployment.mjs'
import { resolveDrovrApiBaseUrl } from '@/lib/subscriber-marketing/drovr-unsubscribe-page'
import { requestBuyerProfileSync } from '@/lib/subscriber-marketing/buyer-profile-sync'
import { DrizzleCaptureMarketingRepository } from '@/lib/subscriber-marketing/drizzle-capture-repository'
import { readContactOwners } from '@/lib/subscriber-marketing/drovr-owner-address-drizzle'
import {
	markAddressDeliverySafely,
	settleAddressAnswer,
} from '@/lib/subscriber-marketing/purchase-address-sweep-marks'
import { decideOwnerAddress } from '@/lib/subscriber-marketing/drovr-owner-address'
import {
	deliverResolvedPurchaseEvents,
	drovrPurchaseRecordedEventsFor,
	emailLogHash,
	normalizeResolveEmail,
	purchaseRecordedSourceOf,
	RESOLVE_BEFORE_WRITE_TIMEOUT_MS,
	resolveBeforeWrite,
	resolveDrovrContacts,
	type DrovrContactResolution,
} from '@/lib/subscriber-marketing/drovr-purchase-resolve'
import {
	DROVR_AUTHORITY_TENANT_ID,
	drovrApiKeyForTenant,
} from '@/lib/subscriber-marketing/drovr-shadow-emitter'
import {
	evergreenCouponIdOf,
	evergreenCouponLogId,
	readEvergreenOfferCoupon,
} from '@/lib/subscriber-marketing/evergreen-offer-purchase'
import {
	ensureBuyerContact,
	writePurchaseRecordedContactEvents,
	type PurchaseRecordedSource,
} from '@/lib/subscriber-marketing/lifecycle-contact-events'
import { log } from '@/server/logger'
import { eq } from 'drizzle-orm'

import { FULL_PRICE_COUPON_REDEEMED_EVENT } from '@coursebuilder/core/events/commerce'
import { NEW_PURCHASE_CREATED_EVENT } from '@coursebuilder/core/events/commerce'

async function suppressNewsletterForClaim(purchaseId: string, couponId: string) {
	const configured: string | undefined = env.MARKETING_RESTRICTED_BATCH_PREFIXES
	const prefixes = (configured ?? '')
		.split(',')
		.map((prefix) => prefix.trim())
		.filter(Boolean)
	if (!prefixes.length) {
		if (isProductionDeployment()) {
			void log
				.error('marketing.restricted_batches_unconfigured', { purchaseId })
				.catch(() => undefined)
		}
		return false
	}

	const [coupon] = await db
		.select({ fields: couponTable.fields })
		.from(couponTable)
		.where(eq(couponTable.id, couponId))
		.limit(1)
	// A missing coupon cannot establish eligibility. Still record the purchase.
	if (!coupon) return true
	const batch = coupon.fields?.batch
	return (
		typeof batch === 'string' &&
		prefixes.some((prefix) => batch.startsWith(prefix))
	)
}

/** drovr's read and ingest config, or undefined when it is not configured. */
function drovrPurchaseConfig() {
	const ingestUrl = env.DROVR_SHADOW_INGEST_URL
	const apiKey = drovrApiKeyForTenant(DROVR_AUTHORITY_TENANT_ID)
	const baseUrl = resolveDrovrApiBaseUrl({
		DROVR_API_BASE_URL: env.DROVR_API_BASE_URL,
		DROVR_SHADOW_INGEST_URL: ingestUrl,
	})
	return ingestUrl && apiKey && baseUrl
		? { ingestUrl, apiKey, baseUrl }
		: undefined
}

/** Who drovr has at the buyer's address. Throws when drovr is unavailable. */
async function resolveBuyer(
	purchaseId: string,
	email: string,
	timeoutMs?: number,
): Promise<DrovrContactResolution | { status: 'not-configured' }> {
	const config = drovrPurchaseConfig()
	if (!config) return { status: 'not-configured' }
	const answers = await resolveDrovrContacts({
		emails: [email],
		config,
		timeoutMs,
	})
	return settleAddressAnswer(
		purchaseId,
		email,
		answers.get(normalizeResolveEmail(email)) ?? { status: 'missing' },
	)
}

/**
 * Mirrors every new purchase into the ContactEvent log as purchase.recorded so
 * marketing history replays can see that the contact bought. Runs beside the
 * post-purchase workflow, never inside it: a failure here cannot touch
 * checkout, entitlements, or welcome emails.
 *
 * An evergreen coupon purchase is recorded on the contact the coupon was
 * issued to, not only the buyer's (row 194): that contact's offer is the one
 * still pitching.
 *
 * drovr can have its own contact at the buyer's address, one AI Hero does not
 * hold: a Kit subscriber it could not bind. The record goes there too, because
 * a sale email goes to that address whatever contact AI Hero just created.
 */
export const capturePurchaseContactEvent = inngest.createFunction(
	{
		id: 'capture-purchase-contact-event',
		name: 'Capture Purchase Contact Event',
		idempotency: 'event.data.purchaseId',
		retries: 3,
	},
	[
		{ event: NEW_PURCHASE_CREATED_EVENT },
		{ event: FULL_PRICE_COUPON_REDEEMED_EVENT },
	],
	async ({ event, step }) => {
		// Both loads return hand-picked plain shapes: letting a full Drizzle
		// row type escape step.run makes Inngest's Jsonify walk the entire
		// relational schema type, which pushed the CI typecheck past the
		// default heap limit.
		const purchase = await step.run('load purchase', async () => {
			const row = await db.query.purchases.findFirst({
				where: eq(purchasesTable.id, event.data.purchaseId),
			})
			if (!row) {
				return null
			}
			// bulkCouponId is issued to the buyer, not claimed by them.
			const claimedId = row.couponId ?? row.redeemedBulkCouponId
			return {
				suppressNewsletterBirth: claimedId
					? await suppressNewsletterForClaim(row.id, claimedId)
					: false,
				id: row.id,
				userId: row.userId ?? null,
				productId: row.productId,
				status: row.status,
				totalAmount: String(row.totalAmount),
				purchasedAt: new Date(row.createdAt).toISOString(),
				evergreenCouponId: evergreenCouponIdOf(row) ?? null,
			}
		})
		if (!purchase) {
			await log.warn('contact_event.purchase_recorded.purchase_missing', {
				purchaseId: event.data.purchaseId,
				eventName: event.name,
			})
			return { status: 'skipped', reason: 'purchase-not-found' }
		}

		const user = purchase.userId
			? await step.run('load user', async () => {
					const row = await db.query.users.findFirst({
						where: eq(usersTable.id, purchase.userId!),
					})
					if (!row) {
						return null
					}
					return { email: row.email ?? null, name: row.name ?? null }
				})
			: null

		const evergreenCouponId = purchase.evergreenCouponId
		const evergreenOffer = evergreenCouponId
			? await step.run('load evergreen coupon', async () => {
					const [row] = await db
						.select()
						.from(couponTable)
						.where(eq(couponTable.id, evergreenCouponId))
						.limit(1)
					return readEvergreenOfferCoupon(evergreenCouponId, row ?? null)
				})
			: null
		if (evergreenOffer?.status === 'refused') {
			// Falls back to the buyer's contact, which is what ran before row 194.
			await log.warn(
				'contact_event.purchase_recorded.evergreen_coupon_refused',
				{
					purchaseId: purchase.id,
					couponId: evergreenCouponLogId(evergreenOffer.couponId),
					reason: evergreenOffer.reason,
				},
			)
		}

		const source: PurchaseRecordedSource = {
			...purchaseRecordedSourceOf({
				...purchase,
				createdAt: purchase.purchasedAt,
			}),
			userId: purchase.userId,
			...(purchase.suppressNewsletterBirth
				? { suppressNewsletterBirth: true }
				: {}),
			email:
				user?.email ??
				('customerEmail' in event.data ? event.data.customerEmail : null),
			name: user?.name,
			...(evergreenOffer?.status === 'redeemed'
				? { evergreenOffer: evergreenOffer.redemption }
				: {}),
		}

		// Asked before the write: the write can create an AI Hero contact at this
		// address, after which drovr has two there and may answer conflict.
		const buyerEmail = source.email?.trim()
		const before = buyerEmail
			? await step.run('find drovr contact at buyer address', async () => {
					try {
						return await resolveBeforeWrite(() =>
							resolveBuyer(
								purchase.id,
								buyerEmail,
								RESOLVE_BEFORE_WRITE_TIMEOUT_MS,
							),
						)
					} catch {
						// The local record must not wait on drovr any longer. Asked
						// again below, though the write may have made it a conflict.
						return { status: 'unavailable' as const }
					}
				})
			: undefined

		// Only counts and the log string leave the step: the full summary's
		// decisions/written arrays drag Drizzle record types through Jsonify.
		const summary = await step.run(
			'write purchase-recorded contact event',
			async () => {
				const repository = new DrizzleCaptureMarketingRepository(db)
				await ensureBuyerContact({ repository, buyer: source, warn: log.warn })
				const result = await writePurchaseRecordedContactEvents({
					repository,
					rows: [source],
					redispatchDuplicates: true,
				})
				requestBuyerProfileSync(result)
				return {
					counts: result.counts,
					holderIds: [
						...result.written.map((record) => record.contactId),
						...result.decisions.flatMap((decision) =>
							decision.status === 'skipped' && decision.existing
								? [decision.existing.contactId]
								: [],
						),
					],
					identityResolutionPath: result.decisions
						.map((decision) =>
							decision.status === 'eligible'
								? decision.identityResolutionPath
								: decision.reason,
						)
						.join(','),
				}
			},
		)

		await log.info('contact_event.purchase_recorded.captured', {
			purchaseId: purchase.id,
			eventName: event.name,
			written: summary.counts.written,
			skippedByReason: summary.counts.skippedByReason,
			identityResolutionPath: summary.identityResolutionPath,
			evergreenCouponId: evergreenCouponId
				? evergreenCouponLogId(evergreenCouponId)
				: null,
		})

		const { written, skippedByReason } = summary.counts
		const recordedLocally =
			written > 0 ||
			!(
				skippedByReason['no-existing-contact'] ||
				skippedByReason['dangling-provider-identity']
			)
		if (buyerEmail && before) {
			const recordAtAddress = () =>
				step.run('record purchase on drovr address contact', async () => {
					const answer =
						before.status === 'unavailable'
							? await resolveBuyer(purchase.id, buyerEmail)
							: before
					if (answer.status === 'not-configured') return answer
					const decision = decideOwnerAddress({
						answer,
						holders: new Set(summary.holderIds),
						ownerUserId: source.userId ?? null,
						contactOwners:
							answer.status === 'resolved'
								? await readContactOwners(db, [answer.contactId])
								: new Map(),
					})
					if (decision.status !== 'deliver') return { status: decision.status }
					const config = drovrPurchaseConfig()
					if (!config) return { status: 'not-configured' as const }
					const result = await deliverResolvedPurchaseEvents({
						events: drovrPurchaseRecordedEventsFor(source, decision.contactId),
						config,
					})
					if (result.accepted > 0 && result.rejected === 0) {
						await markAddressDeliverySafely(
							`ai-hero:purchase:${source.purchaseId}`,
							decision.contactId,
						)
					}
					return { status: 'resolved' as const, ...result }
				})
			let drovr: Awaited<ReturnType<typeof recordAtAddress>>
			try {
				drovr = await recordAtAddress()
			} catch (error) {
				// Retries are spent. With no local record this purchase reached
				// nobody, so the run fails. Otherwise the ownership sweep
				// (sweep-purchase-owner-address) can deliver it, but only if drovr
				// has one contact at the address by then. If our write put a
				// second one there it answers conflict, which the sweep never
				// posts to: drovr's own reconciler has those.
				if (!recordedLocally) throw error
				await log.warn('contact_event.purchase_recorded.drovr_deferred', {
					purchaseId: purchase.id,
					emailHash: emailLogHash(buyerEmail),
				})
				return {
					status: written > 0 ? 'written' : 'skipped',
					counts: summary.counts,
				}
			}
			// Most buyers have no second contact: nothing to say about them.
			const quiet =
				drovr.status === 'covered' ||
				(recordedLocally &&
					(drovr.status === 'missing' || drovr.status === 'not-configured'))
			if (!quiet) {
				const fields = {
					purchaseId: purchase.id,
					emailHash: emailLogHash(buyerEmail),
					...(drovr.status === 'resolved'
						? { accepted: drovr.accepted, rejected: drovr.rejected }
						: {}),
				}
				const logName = `contact_event.purchase_recorded.drovr_${drovr.status.replaceAll('-', '_')}`
				const refused =
					drovr.status === 'conflict' ||
					drovr.status === 'other-owner' ||
					(drovr.status === 'resolved' && drovr.rejected > 0)
				await (refused ? log.warn : log.info)(logName, fields)
			}
			if (!recordedLocally) {
				return { status: `drovr-${drovr.status}`, counts: summary.counts }
			}
		}

		return {
			status: summary.counts.written > 0 ? 'written' : 'skipped',
			counts: summary.counts,
		}
	},
)
