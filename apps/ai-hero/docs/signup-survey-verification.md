# Inline signup survey verification

Run from `apps/ai-hero`. These commands use disposable loopback services. The fixture database name is an explicit test guard. Do not target production or a shared development database. On Sloat, Docker requires the audited sudo lease inside the rats-nest fence (Nov 25); plain `docker` lacks socket access. The launch desk independently ran the MySQL 8.4 and Redis 8 containers on Sloat and both original integration tests passed.

```sh
docker run --rm -d --name aih-survey-mysql -p 127.0.0.1:13389:3306 \
  -e MYSQL_DATABASE=signup_survey_test -e MYSQL_USER=survey_test \
  -e MYSQL_PASSWORD=local-test-only -e MYSQL_ROOT_PASSWORD=local-root-only mysql:8.4 \
  --innodb-use-native-aio=OFF --mysqlx=OFF
# After init completes, confirm TCP readiness before applying the schema:
docker exec aih-survey-mysql mysql --protocol=TCP -h 127.0.0.1 -usurvey_test -plocal-test-only signup_survey_test -e 'SELECT VERSION()'
for f in \
  src/db/migrations/20260504_ai_hero_subscriber_marketing_gate_a.sql \
  src/db/migrations/20260714_ai_hero_optin_attribution.sql \
  src/db/migrations/plans/20260908_contact_email_equivalence.sql \
  src/lib/signup-survey/question-response.test-fixture.sql; do
  docker exec -i aih-survey-mysql mysql -usurvey_test -plocal-test-only signup_survey_test < "$f" || break
done

docker run --rm -d --name aih-survey-redis -p 127.0.0.1:16389:6379 redis:8
# Sloat has redis-cli through mise. If redis-cli is already on PATH, omit the mise prefix.
SIGNUP_SURVEY_MYSQL_URL=mysql://survey_test:local-test-only@127.0.0.1:13389/signup_survey_test \
SIGNUP_SURVEY_REDIS_URL=redis://127.0.0.1:16389/0 \
NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME=test_cloud \
  mise exec redis@8.10.3 -- pnpm exec vitest run -c vitest.config.ts \
  --maxWorkers=4 --minWorkers=1 src/lib/signup-survey/signup-survey.{mysql,redis}.integration.test.ts

docker stop aih-survey-mysql aih-survey-redis
```

The contact tables use the app migration SQL. `AI_QuestionResponse` predates that SQL history. Its fixture now matches production reader-role `SHOW CREATE TABLE` (schema only), including the unique survey/question/respondent key, all secondary indexes, `utf8mb4_0900_ai_ci` and the JSON `{}` default. No migration is needed.

The MySQL test invokes the existing-contact lookup, Drizzle repository, answer writer, registered survey provider and product/revenue correlation provider. It verifies that no contact, provider identity or contact event is created for an unknown Kit address and that even a proof-bearing inline answer stays out of product/revenue reporting. The drovr dispatcher is a spy: no marketing or network side effects. The Redis test uses the actual Upstash SDK against a loopback REST shim and real Redis, exercising the production Lua and Redis command semantics without an Upstash account.

## Route table gate

Run from a clean checkout of the app for both base and head. Use a disposable, migrated AI Hero fixture database with at least one public post, list and dictionary term so the dynamic route patterns have prerender inputs. The MySQL unit/integration fixture above is not the full application schema. Point Redis at an empty loopback Upstash-compatible REST test service (no flag key), and fence outbound traffic so missing fixtures cannot use live providers. Do not load a production env file. The `pnpm build` wrapper has a live CTA-report prebuild; invoke Next directly after building its workspace dependencies:

```sh
pnpm --filter @ai-hero/course-sync-schema --filter @ai-hero/front-desk-support \
  --filter @ai-hero/learner-agent build
SKIP_ENV_VALIDATION=1 NEXT_TELEMETRY_DISABLED=1 \
  NEXT_PUBLIC_URL=https://aihero.example.test NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME=test_cloud \
  NEXTAUTH_URL=https://aihero.example.test NEXTAUTH_SECRET=synthetic-inline-survey-build-only \
  DATABASE_URL=mysql://survey_build:local-test-only@127.0.0.1:13389/aihero_build_fixture \
  UPSTASH_REDIS_REST_URL=http://127.0.0.1:18089 UPSTASH_REDIS_REST_TOKEN=synthetic \
  STRIPE_SECRET_TOKEN=sk_test_synthetic_build_only \
  pnpm exec next build
```

The launch desk will compare route markers and generated paths from `.github/workflows/next-build.yaml`, which builds against the migrated `ai_hero_build` schema and a Typesense stub. Compare `/newsletter`, `/learn`, the dictionary index and entries, and `/(content)/[post]` for articles and canonical list slugs. An eligible render reads a tagged Next data-cache entry even when the flag is off. A cached false value needs no Redis call. A miss or revalidation attempts one Redis GET with a 150 ms wait budget; on failure, render the ordinary form without caching the failure. A route-cache hit does not run the render again. `/newsletter` keeps main's `/confirm` hand-off and does not read survey availability. `/learn` and both dictionary pages render their CTA heading, byline and backdrop outside the boundary; an inert flag-off form reserves the same space. Post and list keep their existing cell boundaries. Hosted build on merge `237c8e31` versus main `2ceb226a` kept the route markers and revalidate periods; its only route-table addition was `ƒ /api/signup-survey`. Recheck on the review commit. The toggle immediately expires the data tag rather than invalidating the entire `[post]` route family. The answer, offer, and fact paths always check live state. An already loaded page need not re-render after a flip; a stale form cannot issue or save an offer against a disabled flag. The test runs the real authenticated admin action with a fake cache boundary: it verifies the key, both flag directions and the exact expiry tag, not Next's persisted tag invalidation. The hosted route table checks prerendering, not expiry. For the expiry gate, use a full isolated Next deployment with an authenticated admin and disposable Redis: warm an eligible route with the flag off, flip through `/admin/flags`, open a fresh request and check the offer; repeat in reverse. Do not use the live admin for this proof.

## Controlled rollout and analysis

Use a tagged synthetic signup in full Next. Verify existing signup cookies and attribution and the survey grant itself. Verify that opening, skipping and answering a Kit survey never creates a contact or provider identity. Only a matching signed-in email lets an answer look up an existing contact; no match leaves it session-only. With only the survey enabled, save a local DOI Q1 and verify zero forwarded facts. For a separately authorized isolated test, enable both forwarding switches, confirm the matching tenant/contact/form using the same browser, and verify exactly one forwarded fact. Repeat from a different browser and confirm there is no forwarded fact. An already-confirmed result is eligible with real same-browser proof. A signed-in session must match the grant contact email. Unproven or still-unconfirmed DOI goals end local-only after 24 hours; count `survey.interest_fact.recorded` with outcome `local-only-proof-or-consent-timeout`. The answer grant expires at 15 minutes. The confirmation-only cookie expires at 24 hours and cannot authenticate an answer. The browser holds one fixed-name cookie per path, not one per signup: the latest offer replaces the answer proof; the latest DOI offer replaces the confirmation proof. An older survey closes quietly if superseded. Skip and dismiss remain available while saving. They abort the browser's request and ignore its completion; they cannot undo a write the server already committed. The grant cap (40) counts every valid request, including 425 evidence polls. Evidence pending has its own telemetry. A failed evidence write attempts to leave a short-lived terminal marker without overwriting a successfully committed receipt. A 410 or exhausted cap closes the survey without a save error. Signing reuses `NEXTAUTH_SECRET` with a separate HMAC domain; rotation invalidates outstanding grants and confirmation cookies.

Drovr source readback at `058962d59`: this app posts to `/signups`, whose PostShiba footer uses `apps/api/src/postshiba/ports.ts:194–199,269` and `apps/api/src/confirm/link.ts:49–66`. `packages/domain-signup/src/token.ts:6–15,43–55` emits `c1` with `c`, `exp`, `f`, `iat`, `p=confirm` and `t`; `packages/kernel/src/signed-token.ts:46–60` signs `version.base64url(JSON)` with HMAC-SHA256. The synthetic fixture mirrors that serializer with a test key. AI Hero reads claims only **after** drovr accepts the exact token on `POST /confirm`. Public intake's `s3` token is a different flow (`apps/api/src/intake/native-owner.ts:711–723,752`, `packages/domain-signup/src/subscriber-token.ts:5–16,46–49`). If the `/signups` contract changes, unsupported envelopes or claims stay local and are counted, with no token or identity in the warning.

`AIH_DROVR_SIGNUP_SURVEY_GOALS_ENABLED` defaults off and is required alongside `AIH_DROVR_SURVEY_INTEREST_FACTS_ENABLED` and the survey flag. Turning on both forwarding switches sends one eligible Q1 fact to drovr, **not an email or enrollment**. Drovr's `apps/api/src/campaign-cohorts.ts:261–293` writes the fact store and returns a separate materialization operation. `packages/content/src/tenants/org-aihero-segments.ts:35–53` maps the kind to `workflow_goal`, so a separately materialized and sent campaign can change who receives a pitch. No campaign or provider configuration was changed.

`interest-fact-record` has five retries and a throttle of ten starts per second. There is no function-level concurrency override or finish timeout; active steps share account concurrency (numeric account quota not verified). The 800-second Next handler limit is per invocation. Inngest [durable sleeps](https://www.inngest.com/docs/durable-execution/primitives/step-sleep) use no execution concurrency, and its [shortest plan run limit](https://www.inngest.com/docs/usage-limits/inngest) is 30 days. The waits total 24 hours (10s + 290s + 55m + 23h). At 700 signups/day, even if every signup produces an eligible Q1 and every run waits the full day, expect about 700 open runs in steady state, not 700 concurrent invocations. At 25% eligibility/full-day waiting that drops to about 175. With the forwarding switch off, inline survey goals open no runs.

Analyze raw answers by `surveyId`, `respondentKey` (`signup-session:<id>`) and `questionId`. To analyze by contact, use `fields.verifiedContactId` only when present, join to `AI_Contact.id`, and dedupe per contact/question using the earliest verified non-deleted answer with row ID as a deterministic tie-break. No address joins. Never infer ownership from a provider list state. Use `AI_QuestionResponse` rather than `AI_ContactEvent` because these answers can belong to an anonymous survey session and must not create contact history or dispatch marketing events. Reader audit: the admin and API analytics indexes join registered survey resources; their detail queries and `surveys-query` / `surveys-api` are survey-scoped. The generic registered provider and product/revenue provider explicitly exclude inline rows, and legacy conversion readers require a user ID. Checkout tRPC reads its own survey/question IDs. The quiz path writes but does not export these answers. No tracked app export or backfill script directly reads the table; ad hoc or external readers were not inspected. Drovr Q1 analyses use the confirmed existing kind and dedupe by canonical contact. Follow-up: define the drovr fact kinds and retention/redaction policy for Q2 “Why now?” and Q3 “What would that help you do?”; do not export their raw text by default.

`/confirm` without `t` gives the inbox/link instruction, spam help and an address hint. The old no-Kit-ID redirect includes `email` and omits the Kit subscriber ID; the address is display-only. Inline keeps the inbox/link and spam help without putting the address in a URL. The `flow=course` lesson copy is a separate path and remains unchanged. With `t`, the existing email link still opens the token-state UI, including expired-link resend, suppression and already-confirmed outcomes. Resend requires that email token; the untokened post-signup page never offered it.

Compare three-day rates using accepted signups and provider confirmations from #831, not `/confirm` page views. That comparison measures the combined change (inline confirmation and the survey), not survey questions in isolation. When the inline path replaces a `/confirm` navigation, it queues one virtual `page_view` for the configured GA and Ads destinations using the absolute `/confirm` URL, without the legacy email or subscriber ID query. One-click and list paths that never redirected do not emit it. A component test checks the exact tag command and the absence of a duplicate on the redirect path. The root tags still load on signup pages; there is no separate `/confirm`-specific Ads conversion ID or Tag Manager hook in app source. The test proves the outbound command, not external Google rule matching or reporting. Before any flip, check GA DebugView and Ads Tag Assistant against an authorized synthetic redirect and inline success. Keep #831 confirmations as the decision metric. Existing `subscribed` events, identity cookie write, attribution and server-side Ads signup uploads remain.
