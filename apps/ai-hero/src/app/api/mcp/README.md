# AI Hero read capabilities

Connect a Streamable HTTP client to `https://www.aihero.dev/api/mcp` with an
`Authorization: Bearer` header containing an AI Hero personal access token.
See `/api` for issuance and revocation. Keep the token out of URLs, source
control and transcripts. The retired learner server at `/mcp` is independent.

Use the same token for `GET /api/capabilities`. Each entry gives a name,
a POST path and an input schema. POST a JSON object to the returned
`/api/capabilities/{name}` path and read `data` on success. For analytics
scripts, `GET /api/analytics` lists the permitted surfaces. A request such
as `GET /api/analytics?surface=summary&range=7d` keeps the analytics
envelope around that same capability result. Device tokens and browser
sessions continue to use the existing analytics route.

The MCP endpoint supports revisions `2025-11-25` and `2025-06-18`.
Each POST verifies the token. Send `initialize`, `notifications/initialized`,
then `tools/list`. Call the exact addresses returned by discovery. The server
returns JSON responses and accepts notifications with HTTP 202. It does not
issue a session ID or provide a standalone event stream.

| Scope            | Reads                                                                              |
| ---------------- | ---------------------------------------------------------------------------------- |
| `analytics:read` | 34 general reports; active owners see 36 in `/api/analytics` and seven Drovr tools |
| `content:read`   | Six CMS reads including drafts and survey definitions                              |
| Both             | Product metadata joined to paid revenue                                            |

A 401 requires a current PAT. A 403 means the requested view or tool is
unavailable to this caller. No write scope expands this server. Inspect
`isError` and `structuredContent.error.code` before using a result. Treat
`unavailable`, `refused`, unknown sections and missing days as missing evidence.
Check the returned timestamps and coverage before comparing periods.

## Drovr operator setup

`mcp/drovr.ts` resolves the HTTPS API base with `resolveDrovrApiBaseUrl(process.env)`.
It prefers `DROVR_API_BASE_URL`, which is optional when `DROVR_SHADOW_INGEST_URL`
is set. For example, `https://api.drovr.sh/events` supplies the fallback origin
`https://api.drovr.sh`.

Set the server-side `DROVR_AGGREGATE_KEY_ORG_AIHERO` to a revocable `drovr_ag_` **aggregate-only**
key for `org-aihero`. Leave it unset until the tenant permission is
available. The mount refuses any non-`drovr_ag_` key (such as a wide `drovr_sk_`
key) before calling Drovr. AI Hero checks the caller's PAT on each request and
mounts Drovr tools only for an active AI Hero tenant owner holding
`analytics:read`. Every other principal is refused at the door before any Drovr
call. Drovr authorizes the tenant key without individual caller delegation.

| Method and path              | Contract                                                                  |
| ---------------------------- | ------------------------------------------------------------------------- |
| `GET /audience-total`        | Last completed census with `asOf`                                         |
| `POST /engaged_readers`      | Up to three distinct `windows`, 1 to 90 days each                         |
| `POST /broadcast_engagement` | Fixed `tenantId` and 1 to 50 exact `broadcastIds`                         |
| `GET /signup-counts`         | Inclusive UTC `from` and `to` dates, up to 31 days                        |
| `GET /journey-funnel`        | Inclusive dates and `journey=crash-course-evergreen-offer`, up to 92 days |

For newsletter readership, prefer `drovr__newsletter_engaged_readers` with
`{"windows":[7,30,90]}` (the default), or
`GET /api/analytics?surface=newsletter/engaged-readers&windows=7,30,90`.
The legacy `drovr__engaged_readers` accepts a single `days` argument; Drovr
caps it at 90 days, and distinct counts can't be added to recover 180 days.
The admin dashboard uses the same app credential as newsletter signups;
all PAT routes use only the aggregate credential. While Drovr excludes
`engaged_readers` from the aggregate allowlist, those routes report it as
unavailable. Unknown is not zero. Partial periods are not comparable.
The newsletter series uses the existing optional `AIH_KIT_SIGNUPS_HISTORY_JSON`
for the frozen period. Current broadcast measurements use the aggregate
endpoint. The two Kit attribution reads are unavailable when owned reporting
is enabled because the general reporting client can also read transition data.

## Changing the selection

Declare a classified action with a strict input schema and a narrow output
projection. Select it explicitly in `plan.ts`. A rename changes only the
mounted leaf. The join uses the guarded Products and Revenue ports on the originating surface. Removing a source from the plan also retires its joins.
The upstream composer reserves the leaf `search`. Use `cms__search_content`
for the CMS search action. RPC and code mode are disabled.

Run `pnpm --filter ai-hero test src/app/api/mcp src/app/api/analytics agent-discovery` from the repo root.
