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
3. else the contact behind the owner's ai-hero provider identity, under the
   same guard (the SQL does not read this step: a purchase reachable only that
   way is listed each run and skipped by the writer as already recorded);
4. else `ensureOwnerContact` creates the owner's own contact.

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

Tests: purchase-owner-rehome.test.ts "the owner guard" (a contact with the
owner's email and another userId is never written, dry run included; userId
contact preferred over email contact), and the MySQL file (guard on real tables).

## What the reconciler counts as covered

A fact on the owner's userId contact; or, only when the owner has no userId
contact, on a NULL-userId contact with the owner's email. After the writer runs,
the MySQL test "no starvation" shows those purchases drop out of the list.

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
Tests: purchase-owner-rehome-batch.test.ts (outcome counting, subprocess refusals,
nonzero exit, counts-only output with no ids).
