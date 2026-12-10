import {
	type DrovrDeliveryConfig,
	type DrovrDeliveryOutcome,
	type DrovrShadowEvent,
	canAdmitDrovrContact,
	DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
	mapDrovrShadowFact,
} from './drovr-shadow-emitter'
import { drovrProblemCodes } from './drovr-stop-verdict'
import {
	buildEntitlementRecordedEvent,
	buildPurchaseRecordedEvent,
	type EntitlementRecordedSource,
	type PurchaseRecordedSource,
} from './lifecycle-contact-events'
import type { ContactEventRecord, NormalizedContactEvent } from './types'

import { REPLAY_PURCHASE_STATUSES } from './contact-ownership-statuses'

export type OwnershipReplaySource = {
	purchases: PurchaseRecordedSource[]
	entitlements: EntitlementRecordedSource[]
}

export type OwnershipReplayPorts = {
	read(contactId: string): Promise<OwnershipReplaySource>
	deliveredKeys(contactId: string, keys: string[]): Promise<ReadonlySet<string>>
	record(contactId: string, fact: NormalizedContactEvent): Promise<void>
	post(event: DrovrShadowEvent): Promise<DrovrDeliveryOutcome>
}

export async function replayContactOwnership(
	contactId: string,
	ports: OwnershipReplayPorts,
): Promise<number> {
	const { purchases, entitlements } = await ports.read(contactId)
	const evidence = { source: 'ai-hero', strength: 'strong' } as const
	const facts = [
		...purchases
			.filter(({ status }) =>
				REPLAY_PURCHASE_STATUSES.some((valid) => valid === status),
			)
			.map((purchase) =>
				buildPurchaseRecordedEvent(
					purchase,
					evidence,
					purchase.evergreenOffer?.contactId === contactId
						? {
								evergreenOffer: {
									couponId: purchase.evergreenOffer.couponId,
									sameOffer: true,
								},
							}
						: { buyerCopy: Boolean(purchase.evergreenOffer) },
				),
			),
		...entitlements
			.filter(({ change }) => change === 'granted')
			.map((entitlement) =>
				buildEntitlementRecordedEvent(entitlement, evidence),
			),
	]
	if (!facts.length) return 0
	const delivered = await ports.deliveredKeys(
		contactId,
		facts.map((fact) => fact.semanticIdempotencyKey),
	)
	let posted = 0
	for (const fact of facts) {
		if (delivered.has(fact.semanticIdempotencyKey)) continue
		// Directory facts feed the audience ownership read. Do not replay the
		// incidental newsletter birth or the live coupon-conversion side effects.
		const record: ContactEventRecord = {
			...fact,
			id: fact.semanticIdempotencyKey,
			contactId,
			providerIdentityId: '',
			createdAt: fact.occurredAt,
		}
		const event = mapDrovrShadowFact({
			kind: 'contact-event',
			event: record,
		}).find((event) => event.journeyId === DROVR_CONTACT_DIRECTORY_JOURNEY_ID)
		if (!event)
			throw new Error('Ownership replay did not map to a directory fact')
		let directoryEvent = event
		if (event.type === 'purchase.recorded') {
			if (!event.payload || !('productId' in event.payload)) {
				throw new Error('Directory purchase replay is missing a product')
			}
			directoryEvent = {
				...event,
				payload: {
					productId: event.payload.productId,
					at: event.occurredAt,
					// Historical ownership is not a conversion of the current offer.
					sameOffer: false,
					...('via' in event.payload && event.payload.via
						? { via: event.payload.via }
						: {}),
				},
			}
		}
		const outcome = await ports.post(directoryEvent)
		// Drovr appends to its event log before folding. An explicit cold-start
		// refusal is from the fold, not from ingress: the fact is already in the
		// log read by audience ownership and can fold when the directory is born.
		if (
			outcome.status !== 'accepted' &&
			!(
				outcome.status === 'rejected' &&
				drovrProblemCodes(outcome.problem).some(
					(code) =>
						code === 'cold-start-unhandled' ||
						code === 'contact-never-born' ||
						code === 'cold-start-never-born',
				)
			)
		) {
			throw new Error('Drovr did not record contact ownership before birth')
		}
		await ports.record(contactId, fact)
		posted++
	}
	return posted
}

export type BeforeDrovrBirths = (args: {
	events: readonly DrovrShadowEvent[]
	config: DrovrDeliveryConfig
	clampAt: number
}) => Promise<ReadonlySet<string>>

export function beforeDrovrBirths(
	replay: (
		contactId: string,
		config: DrovrDeliveryConfig,
		clampAt: number,
	) => Promise<unknown>,
	alreadyAdmitted?: (contactIds: string[]) => Promise<ReadonlySet<string>>,
): BeforeDrovrBirths {
	return async ({ events, config, clampAt }) => {
		const admissions = events.filter(canAdmitDrovrContact)
		const explicit = new Set(
			admissions
				.filter(
					(e) =>
						e.type === 'contact.created' ||
						e.journeyId !== DROVR_CONTACT_DIRECTORY_JOURNEY_ID,
				)
				.map((e) => e.contactId),
		)
		const contacts = [...new Set(admissions.map(({ contactId }) => contactId))]
		const implicit = contacts.filter((id) => !explicit.has(id))
		// An acknowledged directory profile proves that a maintenance update
		// cannot be the first admission. On a failed shortcut read, do the replay.
		const admitted =
			implicit.length && alreadyAdmitted
				? await alreadyAdmitted(implicit).catch(() => new Set<string>())
				: new Set<string>()
		const pending = contacts.filter((id) => !admitted.has(id))
		const blocked = new Set<string>()
		for (let i = 0; i < pending.length; i += 8) {
			await Promise.all(
				pending.slice(i, i + 8).map(async (id) => {
					try {
						await replay(id, config, clampAt)
					} catch {
						blocked.add(id)
					}
				}),
			)
		}
		return blocked
	}
}
