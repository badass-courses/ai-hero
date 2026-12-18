# Skills confirmation reconciler

The legacy Kit-confirmed cohort is entered (contact, owners, drovr birth) after Kit reports confirmation. Kit has no confirmation webhook registered for AI Hero, so `skills-newsletter-confirmation-reconciler` polls for that cohort. drovr DOI signups have a different owner: drovr records confirmation and the owed course birth in its confirm batch, then repairs delivery through its outbox. Code: `src/inngest/functions/skills-newsletter-confirmation-reconciler.ts` and `src/lib/subscriber-marketing/signup-confirmation-reconciler.server.ts`.

## Persisted DOI split (default off)

`AIH_CONFIRM_RECONCILER_OFF_KIT_ENABLED=true` separates contacts with a persisted `skills-newsletter.doi-requested` event from the legacy Kit-only cohort. It does not infer ownership from today's `DROVR_DOI_FORMS` allowlist. Both mapped forms (9376133 and plain-newsletter asks on 8447166) record this intake event; signed-in direct-Kit enrolment and non-DOI forms remain the explicit legacy exception.

With the legacy flag on and the metrics switch off, `observe-drovr-confirmations-v1` still reads drovr list state by contact ID before the Kit scan, for at most 50 DOI contacts per run. Reads rotate each 15-minute slot; the daily tier includes requests older than 14 days. The step logs `subscriber_funnel.drovr_confirmations_observed` even if the Kit phase subsequently fails. A completed run includes `drovr.counts` (`selected`, `confirmed`, `unconfirmed`, `stopped`, `unknown`, `deferred`, `unkeyed`) and its repair owner.

When the metrics switch is on, that observation becomes a no-op under the same step ID and any memoized legacy result is ignored. `AIH_CONFIRM_RECONCILER_OFF_KIT_ENABLED` still gates excluding persisted DOI contacts with usable email keys from the legacy Kit scan; it does not gate the new metrics poll.

This is consent observation, **not proof of enrolment delivery**. drovr's confirm batch atomically owes `confirm.fold`; its fold births the target course under the same idempotency key, and its outbox drain repairs missed folds. `drovr-signup-deliver`, `drovr-outbox-replay-v1` and `drovr-owner-birth-guard-v1` remain registered and unchanged. Do not create a second course birth from this observation.

Persisted DOI addresses with usable email keys are excluded before the legacy scan evaluates Kit confirmation, tags or course history. Missing or stale keys stay with the legacy evidence guards. The pre-existing global stale-key guard still fails the legacy scan if any Contact key is stale. **The due poll still enumerates Kit's form for the legacy cohort.** A Kit outage still fails that phase with the existing retries.

Unset, false or any value other than literal `true` preserves the existing scan and event path. Roll back by unsetting the flag. This affects only new runs; completed Inngest steps remain memoized. Do not change the flag as part of deploying the metrics observer. Retiring the residual legacy poll needs a separate cohort disposition, including the still-active signed-in direct-Kit branch.

## Drovr confirmation metrics

`AIH_DROVR_CONFIRMATION_METRICS_ENABLED` is off unless it is exactly `true`. Deploy and sync Inngest with it off. Let in-flight legacy runs drain before activating the new environment, and confirm neither function is on an old deployment at cutover. Keep the legacy flag unchanged. The switch is shared: enabling the metrics cron makes the old observation step a no-op without touching Kit enrolment.

The enabled job makes at most 50 list-state GETs per wall-clock quarter: up to 40 recent (including up to 10 for due rechecks and up to 10 for the head) and 10 for older backfill. It saves the cursor after each page, pins the recent window, and shares one 90-second work-start deadline. If an early read reports the Skills form still unconfirmed, that request can get one targeted recheck due 24 hours after intake. A backlog or hold can delay it; the recheck takes a slot from the existing cap. Coverage means read at least once, classified unavailable, or settled unconfirmed after expiry. Active requests are not final. The recent scan stops revisiting requests after the form-link window. drovr's form token lasts seven days per issue, and the request round allows the initial send plus up to two resends (`058962d5`). AI Hero therefore uses a conservative 21-day request-age cutoff plus one second for token rounding. A new DOI request starts a new clock. The terminal lane makes one last read of expired requests, including historical requests never read before, to pick up confirmed evidence or count `settledUnconfirmed`. Its completed watermark is the next pass's lower bound. Read both the recent and terminal watermarks before treating a period as covered.

HTTP 401, 403, 429, 5xx, transport errors, timeouts, invalid bodies and failed confirmation inserts stop both lanes, keep the pending row, and set a shared hold. Follow `Retry-After` where available; otherwise back off exponentially. The observer arms a shared recovery hold before it reads or inserts anything. Redis errors and database scan-query failures stop the poll at its last saved checkpoint; committed facts stay idempotent, and the pre-armed hold delays the next poll even if another Redis write would fail. The observer and reporting share a metrics-only Redis client with a 750 ms request timeout; the app's shared Redis client is unchanged. An isolated 400, 404 or 422 can still advance. If the poll sees one of these responses and they make up more than half of at least 10 GETs in either the current poll or the rolling last 50 reads across both lanes, the poll alarms and holds both cursors and watermarks. After five consecutive holds at that checkpoint, the sixth such poll advances past the rows as unavailable and logs `subscriber_funnel.drovr_signup_metrics_permanent_refusal_advanced` at error level with `skippedUnavailable`. The allowance resets when progress resumes. An independent global refusal still blocks. The rolling sample expires after two hours without a provider read. Missing contact or provider identity counts as `no-identity` without a GET.

A confirmed `skills-newsletter` form is evidence even if the contact subsequently stopped. The drovr API preserves forms in its stopped response. Unknown, including a missing reason, never counts as healthy unconfirmed. Three or more consecutive attempted polls with no confirmations or duplicates warn. Page at error level only if at least 80% of attempts were unavailable in each of three consecutive attempted polls without evidence. Missing identity is already included in unavailable. Healthy unconfirmed reads do not page; idle and backoff polls do not advance either streak. Inspect the reason counts before deciding why coverage is stalled.

Proxy facts are dated to the UTC DOI request day if drovr supplies no timestamp. The poll logs `confirmedProviderDated` and `confirmedProxyDated` for newly written facts, excluding duplicates. The funnel windows and coverage checkpoints both use UTC. Do not sum daily `uniqueSignups`: a single contact can have both a subscription and a confirmation on different days. Read one distinct count for the whole period. Check the persisted sweep/backfill watermarks and hold before comparing days. The first production week's counts replace the pre-deploy estimate. At the first enabled production poll require `counts.confirmed >= 1` distinct, ID-matched confirmation (report counts only).

**Rollback is the switch, not a PR revert.** Turn off `AIH_DROVR_CONFIRMATION_METRICS_ENABLED` and drain in-flight metrics work before resuming legacy reads on the replacement deployment. If a code revert is unavoidable, the fresh and late contact-sync `ne(...)` guard and the confirmation dispatch skips (insert and redispatch) must stay or land first. They keep already-written facts inert. Do not revert the whole PR with those protections missing. Sync Inngest if the function registration changes.

## Kit tiers

The scan is bounded by tiers, never by dropping anyone (row 211, the hawk).

| tier | when | which form signups |
|---|---|---|
| **recent** | every 15 min, `2,17,32,47 * * * *` | joined the form in the last **14 days** |
| **daily** | once a day, `9 5 * * *` (05:09Z) | every signup since the floor |

- **Nobody is dropped:** a learner who confirms on day 20 is entered by the next daily run, up to a day later.
- **The floor** is `SKILLS_CONFIRMATION_RECONCILIATION_START`, 2026-09-25. Joel's call: the backlog stranded before it is let go, not enrolled. The tiers only split what's above it.
- The minutes stay off the quarter hours (the contact-sync reconcile), the fives, and :40 (the owner-birth guard). `concurrency: 1` queues a run that outlasts its slot, so the daily run never overlaps a poll.

## One run

1. **The form:** every state of form 9376133 since the tier's start, the states read in parallel. That's 5 Kit requests, plus a page for each further 1,000 subscribers in a state.
2. **Local evidence:** entries, local opt-outs, value-path sends, and the completion field. **If nobody is left, the run ends here, and Kit is not asked for any list.** Most polls end here.
3. **The opt-out tags first,** the AI Hero and AI Skills unsubscribe tags (8244351, 19251081). A subscriber with either tag opted out and is never entered. A Kit-tag opt-out is never recorded locally, so it stays a candidate every poll; it's excluded here, before email 0 and before the per-candidate checks and their cap. That way opt-outs cost neither, and 100 of them can never starve an older consenting subscriber.
   - **In slices** while the candidates fit in at most **7** creation-day slices: 2 requests a slice. Slices are half-open (`created_after` inclusive, `created_before` exclusive, measured 2026-09-30 on a sequence and on both tags), padded a day each side, overlapping days merged, and at most 7 days long; they're read in parallel.
   - **Whole** past that: about 14 pages today (11,608 and 1,482 members on 2026-09-30, ~5 s a page). So piled-up opt-outs cost at most that, however many.
   - Each run logs `tagRead` (`none`, `sliced` or `whole`).
4. **Email 0,** over the rest only: the two email 0 sequences in the same kind of slices, **at most 20 a run.** A subscriber in either sequence already got course email and is never entered.
   - When the candidates need more than 20 slices, anyone beyond waits a run (`deferredBySliceLimit`).
   - **The recent tier** takes them newest signup first, always, so a fresh confirmer takes the first slice however many stand behind them.
   - **A late confirmer** (signed up days ago, confirmed only now) sorts by signup, so on the recent tier they sit behind every newer standing candidate. If those fill the 20 slices, they wait for the daily tier's rotation: up to ⌈n / 20⌉ days.
   - **n isn't a receipt field.** The candidates needing a slice are `candidates` + `deferredBySliceLimit` + the email 0 members found in the slices. The receipt folds that last group into `excludedCourseHistory`, together with the local and completion-field exclusions, so when `excludedCourseHistory` is 0 it's just the first two. The standing ones, who come back every run, are the email 0 members, `notInKit`, `tagFailed` and `deferredBySliceLimit`.
   - **Measured 2026-09-30,** the first 3 runs on this code, all recent-tier (`generatedAt` 11:39:56Z, 11:47:00Z and 12:02:16Z; Axiom `['vercel'] | where ['vercel.projectName'] == 'ai-hero' and message contains 'confirmation_reconciliation_completed'`): 1–2 candidates, all sent, and every standing count 0, so n = 0. The recent window then still started at the floor, so it covered the daily span. The daily tier's own n waits for its first run on this code, 2026-10-01 05:09Z. Re-read n from the receipts if `deferredBySliceLimit` shows up.
   - **The daily tier** moves its start on by 20 places a day, so for a stable set of standing candidates everyone is in within ⌈n / 20⌉ daily runs (100 standing: 5 days).
   - That bound holds only for a stable set, and only if the daily run runs every day. Candidates arriving or leaving shift it, and the daily warn shows anyone left.
   - **A skipped day costs a whole lap.** The start is `(day × 20) mod n`, set by the calendar, not by the last run. A daily run that fails closed or doesn't happen drops that day's 20 places: those candidates wait a full lap, another ⌈n / 20⌉ days, while everyone else is unchanged. So one skipped run takes the worst wait from ⌈n / 20⌉ to up to 2 × ⌈n / 20⌉ days: at n = 100, from 5 to up to 10, depending on which day of the lap is skipped (6 to 10 for days 0 to 4). Three in a row are also up to 10. Each further skip that lands on the same group adds up to another lap (exactly a lap when n is a multiple of 20; less otherwise, e.g. n = 30 goes from 3 to 4): the same group skipped twice waits up to 15 at n = 100. So treat a day with no `tier: "daily"` completed line as an outage.
   - A **standing candidate** keeps its slice every run: someone in Kit's email 0 list with no local record, a 404 on tags, or a check that keeps failing. That's fine while it's visible: the daily warn splits its count by cause.
5. **Per candidate, newest signup first:** one more, fresh `GET /v4/subscribers/{id}/tags`, which catches a tag applied since the scan. If the subscriber is clear, their `skills-newsletter.subscribed` event is sent **at once**, in its own step. Then the next candidate.
6. **At most 50 sends a run** (`AIH_SKILLS_CONFIRMATION_RECONCILIATION_LIMIT` can pause it with 0 or lower it, never raise it). The limit counts sends, not checks.
7. **At most 100 tag checks a run,** so a run stays inside its slot and Inngest's step cap. Opt-outs never reach the checks (step 3), so only a subscriber Kit answers 404 for, or one whose check keeps failing, can use the cap. The rest are counted `deferred` and go next run. A daily run that leaves anyone for the next run logs `subscriber_funnel.confirmation_daily_deferred` at warn, with `deferred` split by cause: `deferredBySendLimit`, `deferredByCheckCap`, `deferredBySliceLimit` and `tagFailed`. A monitor on it is a follow-up.

Each event's id is `skills-confirmed:<form>:<subscriber>`, which is its idempotency key. Inngest drops a repeat, so a rerun, a retried step, or the daily tier overlapping the recent one enters a subscriber once.

## Kit budget

Kit allows an API key **120 requests per rolling minute**, shared with everything else AI Hero does in Kit.
- **At most 4 requests at once, at most 40 starts a minute.** Each step waits out the pace before it ends, so the next step keeps it.
- **429:** the reader waits out `Retry-After` (seconds or a date, at most 60 s; 1 s, 2 s, 4 s without one), and every request of the reader waits with it, including one that had already reserved its start slot. Only requests already on the wire when the 429 comes back can't be recalled: at most 3, since at most 4 run at once. **Still 429 after 4 attempts: fail closed.**
- **A failed read stops its batch.** Once one email 0 or tag slice fails, no queued or waiting slice read of that run reaches Kit.
- **5xx or no answer:** 3 attempts, then fail closed.
- **The 429 wait lives in one step's reader.** If a step fails and Inngest retries it, the new reader starts at once. What a throttled key costs follows a rule, not one number (Macroscope 4144061150):
  - **Each read (one page) is at most 4 requests.** A read that's throttled 3 times and then answers costs all 4, and the run goes on to the next phase.
  - **Every earlier phase counts.** A scan attempt is the form reads, then the tag slices, then the email 0 slices, each read up to 4 times, plus paging. A failed slice cancels the other slice reads before their next attempt; the 5 form reads have no cancel.
  - **Examples:** with the key already throttled, the form reads alone are 5 × 4 = **20** a scan attempt, **60** with Inngest's 2 retries. A throttle that starts at the first slice is at most 21. But reads that are throttled 3 times and then answer stack up: the form and tag reads getting through that way before email 0 dies is 92 (276 with the retries), and a whole scan like that is 59 reads × 4 = 236, plus paging.
  - **A tag-check step** is 4 attempts a page: **12** with the retries for one page, and 1 + 4 = 5 an attempt (**15**) for a subscriber with two pages whose second is throttled. 429 exhaustion stops the run. Any other tag-check failure only skips that subscriber (`tag-check-failed`); 3 in a row stop the run.
  - Either way, a throttled read sends nothing.
- **A run's cost** (`kit.calls` on each run's receipt):
  - a run that finds no candidate is 5 requests, plus a page for each further 1,000 subscribers in a form state. A run whose only candidates turn out opted out also pays their tag slices (the 12:17Z run on 2026-09-30 was 8);
  - a run with candidates adds 2 per tag slice (or ~14 whole), 2 per email 0 slice (at most 20), and 1 per candidate checked;
  - a typical poll (1 slice, 2–6 confirmations) is about 12–15 (13–14 on the first live polls, 2026-09-30); the worst is about 5 + 14 + 40 + 100 (plus paging);
  - a run above ~100 calls is worth a look (an alert on it is a follow-up).
- **A body that breaks off** after the headers (the timeout firing mid-read) isn't retried: the page reads as malformed and fails closed. A slice fails the run; a tag check skips that subscriber.
- **Each request has 20 s.** A request Kit hasn't answered by then is abandoned and counted as no answer (3 attempts, then fail closed), so a stalled read can't hold a step, or the polls queued behind it. The old run, before row 211, was about 51 (every tag and sequence list in full) and took ~7 min.

## Fail closed

Nobody is entered on partial evidence.
- **The form, a local evidence query, or an email 0 or opt-out tag slice fails:** the run fails and sends nobody. That includes a 4xx, a body that isn't JSON, a malformed page, a next page without a cursor, and a pager past its cap. A stale Contact email key does the same. Inngest retries the run twice; the next poll tries again.
- **One subscriber's tag check fails** (a 4xx other than 404, a malformed or endless page, a 5xx or no answer after the retries): **that subscriber is skipped, unsent**, counted `tagFailed`, logged `subscriber_funnel.confirmation_tag_check_failed`, and checked again next poll. The run goes on to the older candidates, so one bad record never stalls the day-20 confirmers behind it.
- **3 tag checks failing in a row** means Kit, not the subscribers: the run stops, closed.
- **Kit still answering 429 after the backoff,** on any read: the run stops, closed. The key is throttled, so it doesn't go on to other subscribers.
- **A subscriber Kit no longer has** (404 on the tags) is not sent, and the run goes on. It's counted `notInKit`.
- Subscribers sent before a stop stay sent. A retry resends the same event ids, which Inngest drops.

## Logs

Axiom, dataset `vercel`, project `ai-hero`.
- **Each send:** `subscriber_funnel.confirmation_reconciled` with `formId`, `kitSubscriberId`, `eventId`.
  - **It can be logged twice for one send** (Macroscope 4143394594). Inngest's logger turns back on when a re-run reaches its last already-recorded step. If the step after a send fails and retries, the re-run finds that send recorded last and logs it again. The send isn't repeated: it's recorded, and its event id dedupes. `confirmation_tag_check_failed` can repeat the same way.
  - **Count sends by distinct `eventId`,** never by lines. That goes for the downstream `subscriber_funnel.entry_result` (with a `skills-confirmed:` event id) too. It's logged inside a `step.run`, so it repeats when that step's body runs again on a retry.
- **Each run:** `subscriber_funnel.confirmation_reconciliation_completed` with:
  - `tier` (`recent` or `daily`) and its `window`, and `tagRead`;
  - the tier's counts: `kitFormSubscribersFetched`, `inWindow`, `unconfirmed`, `withExistingCourseEntry`, `excludedOptedOut` (local plus tags), `excludedByTag` (at the scan), `excludedByFreshTagCheck`, `excludedByTagTotal` (both), `deferredBySliceLimit`, `excludedCourseHistory` (local, the completion field and email 0), `candidates`, `tagChecked`, `notInKit`, `tagFailed`, `planned` (sent), `deferred` (every cause) with `deferredBySendLimit` and `deferredByCheckCap`;
  - `plannedOlderThanRecentTier`: sent by the daily tier, who joined the form more than 14 days before. It's the daily tier's catch;
  - `kit.calls` (every Kit request, retries included) and `kit.throttled` (the 429s among them).
- **Each skipped tag check:** `subscriber_funnel.confirmation_tag_check_failed` with `kitSubscriberId` and `reason`. The same subscriber failing run after run is a bad record to look at in Kit.
- **Read it:** `kit.throttled` above 0 on more than the odd run means AI Hero's Kit key is near its limit; look for another heavy Kit job. A run that stops logging `completed` is failing closed: look for `ReconcilerEvidenceUnavailableError` on the function in Inngest.

## After a deploy that touches the crons

The first 05:09Z run must log `tier: "daily"` with `window.from` at the floor (2026-09-25). That's the only proof that Inngest's cron payload (`event.data.cron`) is what the code reads. If it logs `recent`, nobody older than 14 days is ever entered: fix it that day.

## Later

- Retire legacy Kit polling only after direct-Kit intake moves and the remaining Kit-only cohort has an explicit disposition. Local tables alone do not enumerate legacy subscribers whose unconfirmed Kit form submission was never captured locally.
