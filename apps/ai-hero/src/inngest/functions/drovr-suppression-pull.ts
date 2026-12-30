import { inngest } from "@/inngest/inngest.server";

/** drovr held 109 pages on 2026-12-26; a run past this is stuck. */
const MAX_PAGES = 400;

/**
 * drovr -> ai-hero stops, hourly, one run at a time. drovr refuses to send to
 * a stopped contact itself; this only brings our own records level. Not
 * registered until AIH_DROVR_SUPPRESSION_PULL_ENABLED is 'true': see
 * inngest.config.ts and lib/subscriber-marketing/drovr-suppression-pull.ts.
 *
 * With AIH_DROVR_SUPPRESSION_PULL_LIMIT set, runs stop once that many rows
 * exist in all, and aren't noted: the first run without it reads from the
 * start.
 */
export const drovrSuppressionPull = inngest.createFunction(
  {
    id: "drovr-suppression-pull-v1",
    name: "drovr: pull suppressions into the ContactEvent stop log",
    retries: 3,
    concurrency: [{ limit: 1 }],
    singleton: { mode: "skip" },
    // Daily full reads and hourly catch-ups share this singleton. Each page
    // gets its own step; finish bounds the entire run.
    timeouts: { finish: "50m" },
  },
  { cron: "TZ=UTC 20 * * * *" },
  async ({ step }) => {
    const [
      { db },
      { env },
      { log },
      {
        addSuppressionPullCounts,
        DROVR_SUPPRESSION_PULL_START,
        pullSuppressionPage,
        suppressionPullLimit,
        suppressionPullSince,
        suppressionPullSkip,
      },
      { createDrizzleSuppressionPullStore, readDrovrSuppressions },
      { drovrApiKeyForTenant, DROVR_AUTHORITY_TENANT_ID },
      { resolveDrovrApiBaseUrl },
    ] = await Promise.all([
      import("@/db"),
      import("@/env.mjs"),
      import("@/server/logger"),
      import("@/lib/subscriber-marketing/drovr-suppression-pull"),
      import("@/lib/subscriber-marketing/drovr-suppression-pull-live"),
      import("@/lib/subscriber-marketing/drovr-shadow-emitter"),
      import("@/lib/subscriber-marketing/drovr-unsubscribe-page"),
    ]);
    const apiKey = drovrApiKeyForTenant(DROVR_AUTHORITY_TENANT_ID);
    const baseUrl = resolveDrovrApiBaseUrl({
      DROVR_API_BASE_URL: process.env.DROVR_API_BASE_URL,
      DROVR_SHADOW_INGEST_URL: env.DROVR_SHADOW_INGEST_URL,
    });
    if (!apiKey || !baseUrl)
      throw new Error("DROVR_API_BASE_URL or DROVR_API_KEY_ORG_AIHERO missing");

    const limit = suppressionPullLimit(env.AIH_DROVR_SUPPRESSION_PULL_LIMIT);
    const skip = suppressionPullSkip(env.AIH_DROVR_SUPPRESSION_PULL_SKIP);

    const store = createDrizzleSuppressionPullStore(db);
    const { startedAt, since } = await step.run("start", async () => {
      const startedAt = new Date().toISOString();
      const last = await store.readLastRuns();
      return { startedAt, since: suppressionPullSince(last, startedAt) };
    });
    let counts = addSuppressionPullCounts();
    let cursor: string | null | undefined;
    for (let page = 1; cursor !== null; page++) {
      if (page > MAX_PAGES)
        throw new Error(`drovr suppressions past ${MAX_PAGES} pages`);
      const at = { since, ...(cursor ? { cursor } : {}) };
      const pulled = await step.run(`page-${page}`, () =>
        pullSuppressionPage(
          {
            readPage: (at) =>
              readDrovrSuppressions({ at, config: { baseUrl, apiKey } }),
            readContacts: store.readContacts,
            // startedAt names the run in every row, for the undo.
            writeStops: (stops) => store.writeStops(stops, startedAt),
            removePulled: (ids) => store.removePulled(ids),
            countWritten: store.countWritten,
          },
          at,
          { limit, skip },
        ),
      );
      counts = addSuppressionPullCounts(counts, pulled.counts);
      cursor = pulled.nextCursor;
    }
    if (limit === undefined)
      await step.run("finish", () =>
        store.writeLastRun(startedAt, since === DROVR_SUPPRESSION_PULL_START),
      );
    const fields = { run: startedAt, since, limit, ...counts };
    if (counts.liftedButStopped > 0 || counts.noIdentity > 0)
      await log.warn("drovr.suppression_pull.completed", fields);
    else await log.info("drovr.suppression_pull.completed", fields);
    return fields;
  },
);
