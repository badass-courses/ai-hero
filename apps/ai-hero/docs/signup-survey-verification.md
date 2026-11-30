# Inline signup survey verification

Run from `apps/ai-hero`. These commands use disposable loopback services. The fixture database name is an explicit test guard. Do not target production or a shared development database.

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

The contact tables use the app migration SQL. `AI_QuestionResponse` predates that SQL history. Its test fixture uses the checked-in Drizzle schema and a production reader-role `DESCRIBE` (schema only). The production read verified the primary key and the `respondentKey`, `surveySessionId`, and JSON `fields` columns. No migration is needed for this change.

The MySQL test invokes the actual identity resolver, Drizzle repository and answer writer. The drovr dispatcher is a spy: no real marketing or network side effects. The Redis test uses the actual Upstash SDK against a loopback REST shim and real Redis, exercising the production Lua and Redis command semantics without an Upstash account.

For the controlled rollout, use a tagged synthetic signup. Verify the signup cookies and attribution, grant cookie and Kit identity polling in full Next. On the DOI branch, verify a locally saved Q1 with no forwarded fact before confirmation. Confirm the correct form and verify exactly one forwarded fact. Compare three-day rates from accepted signups and actual provider confirmations, not `/confirm` page views.
