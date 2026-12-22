// Types only: fulfilment loads this file and must not load drovr's modules.
import type { DrovrContactResolution } from './drovr-purchase-resolve'

/**
 * One person can be two drovr contacts: the AI Hero contact that holds the
 * purchase, and the contact drovr has at the owner's address. drovr mints its
 * own contact for a Kit subscriber it could not bind, and an account can move
 * to an address an older newsletter contact already has. A sale email goes to
 * the address, so the contact there must hold the ownership fact too.
 *
 * drovr keys events by tenant, contact, journey and key, so the same fact on
 * the second contact is its own event and a repeat of it is deduped.
 */
export type OwnerAddressDecision =
	| { status: 'deliver'; contactId: string }
	/** The contact at the address already holds the fact. */
	| { status: 'covered' }
	| { status: 'missing' }
	| { status: 'conflict' }
	/** That contact is linked to a different AI Hero user: never taken. */
	| { status: 'other-owner' }

export function decideOwnerAddress(args: {
	answer: DrovrContactResolution | undefined
	/** Contacts known to hold this fact. */
	holders: ReadonlySet<string>
	ownerUserId: string | null
	/** AI Hero user id per contact id; a contact AI Hero lacks is absent. */
	contactOwners: ReadonlyMap<string, string | null>
}): OwnerAddressDecision {
	const { answer } = args
	if (!answer || answer.status === 'missing') return { status: 'missing' }
	if (answer.status === 'conflict') return { status: 'conflict' }
	if (args.holders.has(answer.contactId)) return { status: 'covered' }
	const linkedUser = args.contactOwners.get(answer.contactId)
	if (linkedUser && linkedUser !== args.ownerUserId)
		return { status: 'other-owner' }
	return { status: 'deliver', contactId: answer.contactId }
}

/** The addresses to resolve, once each. Blank ones are dropped. */
export const ownerAddresses = (
	emails: readonly (string | null | undefined)[],
): string[] => [
	...new Set(
		emails.flatMap((email) => {
			const normalized = email?.trim().toLowerCase() ?? ''
			return normalized.includes('@') ? [normalized] : []
		}),
	),
]
