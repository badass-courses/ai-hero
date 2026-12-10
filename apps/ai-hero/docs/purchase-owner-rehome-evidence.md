# Purchase owner re-home: evidence

Source excerpts for review of the owner-change re-home. Line numbers are at the
commit that adds this file.

## One documented order (r2)

The re-home path no longer uses the checkout writer's `resolveLifecycleIdentity`
(provider identity first, unguarded email). It uses `resolveOwnerRehomeIdentity`
(lifecycle-contact-events.ts), and the reconciler's SQL mirrors it:

1. the contact with the owner's user id;
2. else the contact with the owner's email, only if its `userId` is NULL (or
   the owner's). A contact owned by another user is never taken;
3. else `ensureOwnerContact` creates the owner's own contact.

There is NO provider-identity step (removed in r3). The reconciler's SQL does
not model one, so a fact held only by a provider-identity contact reads as "not
recorded" to both the writer and the reconciler. MySQL test "a fact held only by
a provider-identity contact" shows it listed, written onto the owner's own
contact, then gone from the list.

The guard in step 2:

```ts
const ownedByOwnerOrNobody = (contact) => !contact.userId || contact.userId === input.userId
let contact = await repository.findContactByUserId(input.userId)
if (!contact && email) {
	const byEmail = await repository.findContactByEmail(email)
	if (byEmail && ownedByOwnerOrNobody(byEmail)) contact = byEmail
}
```

The pre-existing checkout writer (`resolveLifecycleIdentity`) is unchanged and
still has the unguarded email fallback; the re-home never calls it.

## Contact creation and the unique constraints it relies on

`ensureOwnerContact` (lifecycle-contact-events.ts) calls
`createContactAndProviderIdentity` when `(ai-hero, userId)` has no provider
identity, else `createContact` with no identity (so it can never collide with
an identity pointing at a contact the guard refused). Afterwards the writer's
`linkExistingContact` links the contact under `userId`, or under its own id
when `userId` is claimed by another contact.

Constraint: `ProviderIdentity_provider_externalId_uq` (db/schema.ts, unique on
`(provider, externalId)`). `createContactAndProviderIdentity` runs both inserts
in one transaction; on a duplicate-entry error it rolls back its contact and
returns the existing identity's contact. Two racing ensures therefore leave one
contact; MySQL test "two writers racing to ensure a contact that does not exist"
asserts one contact and one fact. `Contact` has no unique on userId or email, so
the guard is in code, not the schema.

## Batch limit

`REHOME_RECONCILE_LIMIT` is 2000 (window was 26 rows, 70 ms). A run that reaches
it logs `contact_event.purchase_rehome_batch_saturated` with the count (unit
tested). A repair run is followed by an empty run (MySQL test).

Tests: purchase-owner-rehome.test.ts "the owner guard" (a contact with the
owner's email and another userId is never written, dry run included; userId
contact preferred over email contact), and the MySQL file (guard on real tables).

## Coverage is decided by the fact, not by a contact (r4)

A purchase is covered for its current owner when either:

- an event with the exact owner key `ai-hero:purchase.recorded:purchase:<id>:owner:<userId>` exists on ANY contact (`ContactEvent_semanticIdempotencyKey_uq` lookup); or
- the checkout record (`…:purchase:<id>`) or its `:buyer` copy sits on any contact whose `userId` is the owner.

Nothing else counts. Exact keys only: no LIKE, so no wildcard escaping. The
writer applies the same test first (`purchaseOwnerFactCovered`,
lifecycle-contact-events.ts) and only then looks for a contact to write to, so
the two cannot disagree. The email contact is used only to find where to write.
Multiple contacts for one userId and a stale owner-keyed fact on an unselected
contact are therefore both covered or both listed, never half-and-half.

## One owner fact at most (concurrency)

The key `ai-hero:purchase.recorded:purchase:<id>:owner:<userId>` is unique:
`uniqueIndex('ContactEvent_semanticIdempotencyKey_uq')` (db/schema.ts). The
repository insert catches a duplicate-key failure, reads the row by key, and
treats it as already recorded (drizzle-capture-repository.ts, `catch` after
`insert(contactEvent)`; MySQL test "two parallel writers" asserts exactly one row). The event path and the reconciler therefore race to the
same key and one wins; the Inngest function also serialises per purchase
(`concurrency: { key: 'event.data.purchaseId', limit: 1 }`).

## Replay script guards (scripts/rehome-purchase-recorded.ts)

```ts
const target = process.env.REPLAY_BACKFILL_TARGET ?? 'replica'
if (target !== (apply ? 'primary' : 'replica')) throw new Error(...)
...
SELECT @@global.read_only AS readOnly, @@global.super_read_only AS superReadOnly
const role = apply ? 0 : 1   // dry run needs a read-only server; apply a writable one
```

A mismatch on either check throws before any purchase is read. Any
per-purchase failure is counted by `runRehomeBatch` and sets `process.exitCode = 1`.
The decision flow lives in purchase-owner-rehome-cli.ts (injected database);
tests in purchase-owner-rehome-batch.test.ts cover a writable server on a dry run,
a read-only server on --apply, an unprovable mode, default dry run, and nonzero
exit after a forced per-purchase failure, plus subprocess runs of the real script
for target refusals and counts-only output.

## Serialising ensures per owner (r4)

The transfer and owner-changed events carry no owner, so
`rehome-purchase-contact-event` reads the current owner and forwards
`ai-hero/purchase.rehome-requested {purchaseId, ownerUserId}`. The reconciler
sends the same event per miss. `perform-purchase-rehome` runs with
`concurrency: { key: 'event.data.ownerUserId', limit: 1 }`, so two ensures for
one owner never overlap across processes; inside one process
`rehomePurchaseRecordedToOwner` also chains calls per owner. The identity-free
`createContact` branch re-reads by userId/email if the create throws. Tests:
the unit and MySQL "two concurrent writes ... rejected provider identity" cases.

## Reach of the safety net

The reconciler covers purchases under 14 days old (and over 30 minutes). Older
unannounced moves need the owner-changed event or the replay script. Accepted.

## Block (c): email-only owners (r5)

Whistler's replica run of r4 listed 569 misses, 552 of them ordinary buyers with
no userId contact whose checkout fact sits on their email-only contact
(userId NULL, same email). Coverage now also counts the checkout or `:buyer`
fact on a contact with userId NULL and the owner's normalized email, but only
when the owner has no contact with their userId (`NOT EXISTS` on
`Contact_userId_idx`). Same test in the SQL and in `purchaseOwnerFactCovered`.
Blocks (a) and (b) are unchanged. Replica count to be confirmed by Whistler.

## r6: duplicate-contact races, email compare, dry-run counts

- `perform-purchase-rehome` holds the concurrency key of the event's owner. If
  the reloaded purchase now belongs to someone else it writes nothing and
  re-emits `rehome-requested` for the current owner (test: owner A request,
  purchase now B).
- The replay script no longer writes. `--apply` sends
  `ai-hero/purchase.owner-changed` (via `replay-script`) for purchases whose
  preview shows work; the keyed function writes. Dry run lists counts only.
- Block (c) now starts from the fact (unique-key lookup), reaches Contact by
  primary key and compares `LOWER(TRIM(contact.email)) = LOWER(TRIM(users.email))`
  on both sides, as the writer does. It needs no email index. The SQL changed,
  so Whistler should re-EXPLAIN.
- Dry run reports `wouldCreate` for owners with no contact (apply creates the
  contact and the fact) instead of calling them skipped.
- The rejected-identity concurrency test counts every contact for that user or
  email, so a duplicate fails it.
