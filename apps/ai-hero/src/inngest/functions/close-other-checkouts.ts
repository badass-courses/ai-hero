import { inngest } from '@/inngest/inngest.server'
import { closeOtherCheckouts } from '@/lib/open-checkouts'
import { log } from '@/server/logger'

import { NEW_PURCHASE_CREATED_EVENT } from '@coursebuilder/core/events/commerce'

/** On its own, so a slow or failing Stripe can't touch the purchase or access. */
export const closeOtherCheckoutsAfterPurchase = inngest.createFunction(
	{
		id: 'close-other-checkouts',
		name: 'Close Other Open Checkouts',
		idempotency: 'event.data.purchaseId',
		onFailure: async ({ event, error }) => {
			await log.error('checkout.others_not_expired', {
				purchaseId: event.data.event.data.purchaseId,
				error: error.message,
			})
		},
	},
	{ event: NEW_PURCHASE_CREATED_EVENT },
	({ event, step }) =>
		step.run('close other checkouts', () =>
			closeOtherCheckouts(event.data.purchaseId),
		),
)
