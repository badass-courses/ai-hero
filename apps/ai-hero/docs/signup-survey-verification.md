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

The MySQL test invokes the actual identity resolver, Drizzle repository and answer writer. The drovr dispatcher is a spy: no real marketing or network side effects. The Redis test uses the actual Upstash SDK against a loopback REST shim and real Redis, exercising the production Lua and Redis command semantics without an Upstash account.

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

Compare route markers and generated paths for `/newsletter`, `/learn`, `/ai-coding-dictionary` and its entries, articles and lists. Availability reads sit behind Suspense (or the existing list boundary) and use the tagged Next data cache; the answer and fact paths always read the live flag. The admin write immediately expires the tag and revalidates the concrete pages and App Router file patterns, including the requested `/lists/[slug]` pattern. That pattern is not itself an App Router page: the canonical list overview is an internal `_page.tsx` rendered by `/(content)/[post]`, so the grouped `[post]` invalidation is what reaches canonical lists.

## Controlled rollout and analysis

Use a tagged synthetic signup in full Next. Verify existing signup cookies and attribution and the survey grant itself. Check that passing through or skipping Kit questions creates no contact; the first answer resolves the provider receipt. On DOI, save a local Q1, confirm the matching tenant/contact/form using the same browser, and verify exactly one forwarded fact. Repeat from a different browser and confirm there is no forwarded fact. An already-confirmed result is eligible with real same-browser proof. A signed-in session must match the grant contact email. Unproven or still-unconfirmed DOI goals end local-only after 24 hours; count `survey.interest_fact.recorded` with outcome `local-only-proof-or-consent-timeout`. The answer grant expires at 15 minutes. Its confirmation-only cookie expires at 24 hours and cannot authenticate an answer. Signing reuses `NEXTAUTH_SECRET` with a separate HMAC domain; rotation invalidates outstanding grants and confirmation cookies.

Analyze raw answers by `surveyId`, `respondentKey` (`signup-session:<id>`) and `questionId`. To analyze by contact, use `fields.verifiedContactId` only when present, join to `AI_Contact.id`, and dedupe per contact/question using the earliest verified non-deleted answer with row ID as a deterministic tie-break. No address joins. Never infer ownership from a provider list state. Registered survey analytics exclude this survey regardless of proof. Drovr Q1 analyses use the confirmed existing kind and dedupe by canonical contact. Follow-up: define the drovr fact kinds and retention/redaction policy for Q2 “Why now?” and Q3 “What would that help you do?”; do not export their raw text by default.

Compare three-day rates using accepted signups and provider confirmations from #831, not `/confirm` page views. The inline path skips the generic GA page view and URL-based Google Ads tag load for that navigation; the root tags still load on the signup page. There is no `/confirm`-specific GA event, ad-pixel conversion, or Tag Manager hook in application source to replay. Existing `subscribed` events, identity cookie write, attribution and server-side Google Ads signup uploads remain. External GA/Ads rules and production kill-switch state are desk checks before the flip.
