import { inngest } from '@/inngest/inngest.server'
import { sendGA4Event, type GA4SendReceipt } from '@/lib/ga4-measurement'
import {
	buildGA4PurchasePayload,
	resolvePurchaseGA4ClientId,
} from '@/lib/ga4-purchase-fields'
import { createShortlinkAttribution } from '@/lib/shortlinks-query'
import { log } from '@/server/logger'
import { decodeGA4Identity } from '@/utils/ga4-identity'

import { NEW_PURCHASE_CREATED_EVENT } from '@coursebuilder/core/events/commerce'

/**
 * Records shortlink attribution for ALL purchase types.
 *
 * This is a dedicated, unfiltered handler that runs for every new purchase
 * regardless of product type (cohort, self-paced, live, etc.).
 *
 * Keeps attribution logic in one place instead of duplicating across
 * product-type-specific workflows.
 */
export const shortlinkAttribution = inngest.createFunction(
	{
		id: 'shortlink-attribution',
		name: 'Record Shortlink Attribution',
		idempotency: 'event.data.purchaseId',
	},
	{ event: NEW_PURCHASE_CREATED_EVENT },
	async ({ event, step, db: adapter, paymentProvider }) => {
		const checkoutSessionId = event.data.checkoutSessionId
		if (!checkoutSessionId || !paymentProvider) {
			return {
				skipped: true,
				reason: 'No checkout session or payment provider',
			}
		}

		const context = await step.run('get attribution context', async () => {
			const purchase = await adapter.getPurchase(event.data.purchaseId)

			if (!purchase) {
				return { skipped: true, reason: 'Purchase not found' }
			}

			const product = await adapter.getProduct(purchase.productId as string)
			const user = await adapter.getUserById(purchase.userId as string)

			if (!user) {
				return { skipped: true, reason: 'User not found' }
			}

			return { purchase, product, user }
		})

		if ('skipped' in context) return context
		const { purchase, product, user } = context

		// Purchase attribution inserts a new row on every call. Keep its checkpoint
		// separate from reads and GA4 so retries do not introduce extra inserts.
		// It also hands on the GA4 value from the session it already fetched.
		const recorded = await step.run('record attribution', async () => {
			let gaClientId: string | undefined
			try {
				const checkoutSession =
					await paymentProvider.options.paymentsAdapter.getCheckoutSession(
						checkoutSessionId,
					)

				gaClientId = checkoutSession.metadata?.gaClientId
				const shortlinkRef = checkoutSession.metadata?.shortlinkRef

				if (!shortlinkRef) {
					await log.info('shortlink.attribution.no_ref_in_metadata', {
						checkoutSessionId,
						purchaseId: purchase.id,
						productId: product?.id,
						productType: event.data.productType,
						metadata: checkoutSession.metadata,
					})
					return {
						skipped: true,
						reason: 'No shortlink reference in metadata',
						gaClientId,
					}
				}

				await log.info('shortlink.attribution.found_ref', {
					checkoutSessionId,
					shortlinkRef,
					purchaseId: purchase.id,
					productId: product?.id,
					productType: event.data.productType,
				})

				await createShortlinkAttribution({
					shortlinkSlug: shortlinkRef,
					email: user.email,
					userId: user.id,
					type: 'purchase',
					metadata: {
						productId: product?.id,
						productName: product?.name,
						purchaseId: purchase.id,
						totalAmount: purchase.totalAmount,
						productType: event.data.productType,
					},
				})

				await log.info('shortlink.attribution.recorded', {
					shortlinkRef,
					purchaseId: purchase.id,
					productType: event.data.productType,
				})

				return {
					recorded: true,
					shortlinkRef,
					userId: user.id,
					gaClientId,
				}
			} catch (error: any) {
				await log.warn('shortlink.attribution.error', {
					checkoutSessionId,
					purchaseId: purchase.id,
					error: error.message,
				})
				return { error: error.message, gaClientId }
			}
		})
		const { gaClientId: metadataGA4ClientId, ...result } = recorded

		const ga4Result = await step.run('emit-ga4-purchase', async () => {
			// Course Builder drops `ga` from a snapshot that would exceed Stripe's
			// 500-character limit, but keeps the flat metadata key.
			const identity =
				decodeGA4Identity(resolvePurchaseGA4ClientId(purchase.fields)) ??
				decodeGA4Identity(metadataGA4ClientId)

			// GA4 needs the client_id its own tag generated. It counts any other id as
			// a new user with no traffic source, so a made-up one books the revenue as
			// unassigned. Send nothing instead; Stripe and the purchase row hold it.
			const ga4: GA4SendReceipt = identity
				? await sendGA4Event(
						buildGA4PurchasePayload({
							identity,
							userId: user.id,
							purchaseId: purchase.id,
							totalAmount: Number(purchase.totalAmount),
							product,
						}),
					)
				: {
						status: 'skipped_missing_client_id',
						eventNames: ['purchase'],
						eventCount: 1,
						reason: 'No _ga cookie was captured for this purchase',
					}

			await log.info('analytics.purchase.ga4_receipt', {
				purchaseId: purchase.id,
				productId: product?.id,
				status: ga4.status,
				eventNames: ga4.eventNames,
				eventCount: ga4.eventCount,
				httpStatus: ga4.httpStatus,
				reason: ga4.reason,
				hasSessionId: Boolean(identity?.sessionId),
			})

			return ga4
		})

		return { ...result, ga4: ga4Result }
	},
)
