import { createHash } from 'node:crypto'
import type { db } from '@/db'
import { contact, coupon, entitlements } from '@/db/schema'
import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'

import { DrizzleCaptureMarketingRepository } from './drizzle-capture-repository'
import {
	evergreenCouponCompletionFor,
	evergreenCouponOwnershipKey,
	evergreenJourneyIdForContact,
	ISSUE_EVERGREEN_COUPON_INTENT_TYPE,
} from './drovr-evergreen-coupon'
import { drovrFailureReasonClass } from './drovr-failure'
import {
	DROVR_AUTHORITY_TENANT_ID,
	DROVR_EVERGREEN_OFFER_JOURNEY_ID,
	mapDrovrShadowFact,
	type DrovrShadowEvent,
} from './drovr-shadow-emitter'
import {
	entitlementId,
	semanticCouponId,
} from './evergreen-offer-journey/coupon-authority'
import { couponIntentKey } from './evergreen-offer-journey/primitives'
import type { SideEffectIntent } from './types'

// Use the Contact and SideEffectIntent key widths without normalizing input.
const nonBlank = (max: number) =>
	z
		.string()
		.min(1)
		.max(max)
		.refine((value) => value.trim().length > 0)

export const CouponAttemptRequest = z.object({
	tenantId: z.literal(DROVR_AUTHORITY_TENANT_ID),
	journeyId: z.literal(DROVR_EVERGREEN_OFFER_JOURNEY_ID),
	kind: z.literal('coupon.issue'),
	contactId: nonBlank(255),
	intentKey: nonBlank(500),
})
type CouponAttemptRequest = z.infer<typeof CouponAttemptRequest>

const intentOwner = CouponAttemptRequest.pick({
	tenantId: true,
	journeyId: true,
	intentKey: true,
})
const reviewReasons = z.array(z.string())
const sha16 = (value: string) =>
	createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 16)

export const COUPON_ATTEMPT_MAX_REQUEST_MS = 60_000

export function couponAttemptKeys(contactId: string) {
	const couponId = semanticCouponId(
		couponIntentKey(evergreenJourneyIdForContact(contactId)),
	)
	return {
		ownershipKey: evergreenCouponOwnershipKey(contactId),
		couponId,
		creditId: entitlementId(couponId),
	}
}

type AttemptKeys = ReturnType<typeof couponAttemptKeys>
type AttemptSnapshot = {
	readAt: string
	row: SideEffectIntent | undefined
	coupon: { id: string } | undefined
	credit: { id: string } | undefined
	contact: { id: string } | undefined
}

type Verdict =
	| {
			verdict: 'absent'
			checked: { ownershipKey: true; semanticCoupon: true; credit: true }
			contact: boolean
	  }
	| {
			verdict: 'other-intent'
			status: SideEffectIntent['status']
			heldIntentKeySha16: string
	  }
	| { verdict: 'pending' }
	| { verdict: 'blocked'; reviewReasons: string[] }
	| { verdict: 'completed'; completion: DrovrShadowEvent }
	| { verdict: 'failed'; reasonClass: string; completion?: DrovrShadowEvent }
	| { verdict: 'unknown'; reason: string }

async function readSnapshot({
	database,
	contactId,
	keys,
}: {
	database: Pick<typeof db, 'transaction'>
	contactId: string
	keys: AttemptKeys
}): Promise<AttemptSnapshot> {
	// Drizzle requires an isolation level to pass accessMode, but Vitess
	// does not support one-shot SET TRANSACTION ISOLATION LEVEL. Use a
	// plain transaction with SELECTs only and verify the session default.
	return database.transaction(async (tx) => {
		const stamp = await tx.execute(sql`SELECT
				CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z') AS readAt,
				@@session.transaction_isolation AS isolationLevel`)
		const clock = stamp.rows[0]
		const readAt: unknown = clock?.readAt
		if (
			stamp.rows.length !== 1 ||
			!validInstant(readAt) ||
			new Date(readAt).toISOString() !== readAt ||
			clock?.isolationLevel !== 'REPEATABLE-READ'
		)
			throw new Error('Primary snapshot clock or isolation unavailable')

		const repository = new DrizzleCaptureMarketingRepository(tx)
		const row = await repository.findSideEffectIntentByIdempotencyKey(
			keys.ownershipKey,
		)
		const [couponRow] = await tx
			.select({ id: coupon.id })
			.from(coupon)
			.where(eq(coupon.id, keys.couponId))
			.limit(1)
		const [creditRow] = await tx
			.select({ id: entitlements.id })
			.from(entitlements)
			.where(eq(entitlements.id, keys.creditId))
			.limit(1)
		const [contactRow] = await tx
			.select({ id: contact.id })
			.from(contact)
			.where(eq(contact.id, contactId))
			.limit(1)
		return {
			readAt,
			row,
			coupon: couponRow,
			credit: creditRow,
			contact: contactRow,
		}
	})
}

const validInstant = (value: unknown): value is string =>
	typeof value === 'string' && Number.isFinite(Date.parse(value))

function classify(
	request: CouponAttemptRequest,
	keys: AttemptKeys,
	snapshot: AttemptSnapshot,
): Verdict {
	const { row, coupon, credit, contact, readAt } = snapshot
	// SQL equality can use a non-binary collation; require exact returned keys.
	if (
		(coupon && coupon.id !== keys.couponId) ||
		(credit && credit.id !== keys.creditId) ||
		(contact && contact.id !== request.contactId)
	)
		return { verdict: 'unknown', reason: 'evidence-key-mismatch' }

	if (!row) {
		if (coupon || credit)
			return { verdict: 'unknown', reason: 'commerce-without-request' }
		return {
			verdict: 'absent',
			checked: { ownershipKey: true, semanticCoupon: true, credit: true },
			contact: !!contact,
		}
	}
	if (
		row.contactId !== request.contactId ||
		row.idempotencyKey !== keys.ownershipKey ||
		row.type !== ISSUE_EVERGREEN_COUPON_INTENT_TYPE ||
		row.provider !== 'kit'
	)
		return { verdict: 'unknown', reason: 'request-row-mismatch' }

	const owner = intentOwner.safeParse(row.metadata?.drovr)
	if (!owner.success)
		return { verdict: 'unknown', reason: 'request-owner-invalid' }
	if (owner.data.intentKey !== request.intentKey) {
		return {
			verdict: 'other-intent',
			status: row.status,
			heldIntentKeySha16: sha16(owner.data.intentKey),
		}
	}

	if (credit && !coupon)
		return { verdict: 'unknown', reason: 'credit-without-coupon' }
	switch (row.status) {
		case 'pending':
		case 'sending':
			// Minting precedes the completion write. A coupon can already exist.
			return { verdict: 'pending' }
		case 'blocked': {
			const reasons = reviewReasons.safeParse(row.reviewReasons)
			if (!reasons.success)
				return { verdict: 'unknown', reason: 'blocked-evidence-invalid' }
			return { verdict: 'blocked', reviewReasons: reasons.data }
		}
		case 'completed': {
			if (!coupon)
				return { verdict: 'unknown', reason: 'completed-without-coupon' }
			const completion = evergreenCouponCompletionFor({
				row,
				tenantId: request.tenantId,
				intentKey: request.intentKey,
				now: readAt,
			})
			if (
				!completion ||
				row.metadata.couponId !== keys.couponId ||
				!validInstant(completion.occurredAt) ||
				!(
					validInstant(row.completedAt) ||
					validInstant(row.metadata.completedAt)
				) ||
				!validInstant(row.metadata.expiresAt)
			)
				return { verdict: 'unknown', reason: 'completion-evidence-invalid' }
			return { verdict: 'completed', completion }
		}
		case 'failed': {
			if (coupon) return { verdict: 'unknown', reason: 'failed-with-coupon' }
			if (!reviewReasons.safeParse(row.reviewReasons).success) {
				return { verdict: 'unknown', reason: 'failure-evidence-invalid' }
			}
			const [completion] = mapDrovrShadowFact({
				kind: 'side-effect-intent-failed',
				intent: row,
			})
			return {
				verdict: 'failed',
				reasonClass: drovrFailureReasonClass(row),
				...(completion ? { completion } : {}),
			}
		}
		default:
			return { verdict: 'unknown', reason: 'unexpected-row-status' }
	}
}

export async function lookupCouponAttempt(
	request: CouponAttemptRequest,
	database: Pick<typeof db, 'transaction'>,
) {
	const { contactId, intentKey, ...echo } = request
	const identity = {
		...echo,
		routeVersion: 1,
		contactSha16: sha16(contactId),
		intentKeySha16: sha16(intentKey),
	}
	const keys = couponAttemptKeys(contactId)
	let snapshot: AttemptSnapshot
	try {
		snapshot = await readSnapshot({ database, contactId, keys })
	} catch {
		// Driver errors can contain interpolated keys; never emit them.
		return {
			status: 503,
			body: { ...identity, verdict: 'unknown', reason: 'primary-read-failed' },
		}
	}
	return {
		status: 200,
		body: {
			...identity,
			readAt: snapshot.readAt,
			consistency: 'primary',
			maxRequestMs: COUPON_ATTEMPT_MAX_REQUEST_MS,
			...classify(request, keys, snapshot),
		},
	}
}
