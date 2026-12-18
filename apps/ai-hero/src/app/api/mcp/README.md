# AI Hero MCP

Connect a Streamable HTTP client to `https://www.aihero.dev/api/mcp` with an
`Authorization: Bearer` header containing an AI Hero personal access token.
See `/api` for issuance and revocation. Keep the token out of URLs, source
control and transcripts. The retired learner server at `/mcp` is independent.

Each POST verifies the token. Send `initialize`, `notifications/initialized`,
then `tools/list`. Call the exact addresses returned by discovery. The server
returns JSON responses and accepts notifications with HTTP 202. It does not
issue a session ID or provide a standalone event stream.

| Scope            | Reads                                                                    |
| ---------------- | ------------------------------------------------------------------------ |
| `analytics:read` | Aggregate analytics and tenant newsletter measurements                   |
| `content:read`   | CMS metadata, editorial content including drafts, and survey definitions |
| Both             | Product metadata joined to paid revenue                                  |

A 401 requires a current PAT. A 403 means the requested view or tool is
unavailable to this caller. No write scope expands this server. Inspect
`isError` and `structuredContent.error.code` before using a result. Treat
`unavailable`, `refused`, unknown sections and missing days as missing evidence.
Check the returned timestamps and coverage before comparing periods.

## Drovr operator setup

Set server-side `DROVR_API_BASE_URL` to the HTTPS Drovr API base and
`DROVR_AGGREGATE_KEY_ORG_AIHERO` to a revocable `drovr_ag_` **aggregate-only**
key for `org-aihero`. Leave the latter unset until the tenant permission is
available. The mount refuses any non-`drovr_ag_` key (such as a wide `drovr_sk_`
key) before calling Drovr. AI Hero checks the caller's PAT on each request and
mounts Drovr tools only for an active AI Hero tenant owner holding
`analytics:read`; every other principal is refused at the door before any Drovr
call. Drovr authorizes the tenant key without individual caller delegation.

| Method and path              | Contract                                                                  |
| ---------------------------- | ------------------------------------------------------------------------- |
| `GET /audience-total`        | Last completed census with `asOf`                                         |
| `POST /engaged_readers`      | One requested window in `windows`, in days                                |
| `POST /broadcast_engagement` | Fixed `tenantId` and 1 to 50 exact `broadcastIds`                         |
| `GET /signup-counts`         | Inclusive UTC `from` and `to` dates, up to 31 days                        |
| `GET /journey-funnel`        | Inclusive dates and `journey=crash-course-evergreen-offer`, up to 92 days |

The reader contract at Drovr revision `75028c1256` caps windows at 90 days.
The adapter accepts 30, 90 or 180 and sends each separately. A declined
180-day request cannot be reconstructed by adding distinct counts.
The newsletter series uses the existing optional `AIH_KIT_SIGNUPS_HISTORY_JSON`
for the frozen period. Current broadcast measurements use the aggregate
endpoint. The two Kit attribution reads are unavailable when owned reporting
is enabled because the general reporting client can also read transition data.

## Changing the selection

Declare a classified action with a strict input schema and a narrow output
projection. Select it explicitly in `plan.ts`. A rename changes only the
mounted leaf. Joins must declare all source addresses and use the supplied
read function. Removing a source from the plan also retires its joins.
Run `pnpm exec vitest run -c vitest.config.ts src/app/api/mcp` from the app.
