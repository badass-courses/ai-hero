# Purchase owner re-home: evidence

Source excerpts for review of the owner-change re-home. Line numbers are at the
commit that adds this file.

## Which contact the writer picks (`resolveLifecycleIdentity`, lifecycle-contact-events.ts)

In order, for an owner with a user id:

1. `findProviderIdentity('ai-hero', userId)`, then that identity's contact.
2. `findContactByUserId(userId)`, else `findContactByEmail(email)`:

```ts
const contact =
	(input.userId ? await repository.findContactByUserId(input.userId) : undefined) ??
	(email ? await repository.findContactByEmail(email) : undefined)
```

`ensureBuyerContact` creates a contact only when none resolves, and never
creates one keyed on an address.

**Finding (not changed here):** `findContactByEmail` in
drizzle-capture-repository.ts selects `WHERE email = ?` with no userId filter,
so the email fallback can return a contact that carries a DIFFERENT user id.
This is the existing buyer-contact behaviour the checkout writer already has;
the re-home inherits it. The reconciler is stricter (its email branch accepts
only `Contact.userId IS NULL`, and only when the owner has no userId contact),
so for such a purchase it keeps listing it and the writer decides. A guard in
the re-home helper (skip when the resolved contact has another user id) is a
small follow-up if the desk wants it.

## What the reconciler counts as covered

A fact on the owner's userId contact, or, only when the owner has no userId
contact, a fact on a NULL-userId contact with the owner's email. The provider
identity route (step 1 above) is not read by the query; a purchase reachable
only that way is listed each run and skipped by the writer as already recorded.

## One owner fact at most (concurrency)

The key `ai-hero:purchase.recorded:purchase:<id>:owner:<userId>` is unique:
`uniqueIndex('ContactEvent_semanticIdempotencyKey_uq')` (db/schema.ts). The
repository insert catches a duplicate-key failure, reads the row by key, and
treats it as already recorded (drizzle-capture-repository.ts, `catch` after
`insert(contactEvent)`). The event path and the reconciler therefore race to the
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
per-purchase failure sets `process.exitCode = 1`.
