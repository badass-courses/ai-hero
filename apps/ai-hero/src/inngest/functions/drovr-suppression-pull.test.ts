import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  created: [] as {
    config: unknown;
    trigger: unknown;
    handler: (context: unknown) => Promise<unknown>;
  }[],
  env: {} as Record<string, string | undefined>,
  readLastRuns: vi.fn(
    async (): Promise<{ any?: string; full?: string }> => ({}),
  ),
  countWritten: vi.fn(async () => 0),
  writeLastRun: vi.fn(async () => {}),
  writeStops: vi.fn(async () => {}),
  removePulled: vi.fn(async (ids: string[]) => ids.length),
  readPage: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn() },
}));

vi.mock("@/inngest/inngest.server", () => ({
  inngest: {
    createFunction: (config: unknown, trigger: unknown, handler: never) => {
      mocks.created.push({ config, trigger, handler });
    },
  },
}));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/env.mjs", () => ({ env: mocks.env }));
vi.mock("@/server/logger", () => ({ log: mocks.log }));
vi.mock("@/lib/subscriber-marketing/drovr-shadow-emitter", () => ({
  DROVR_AUTHORITY_TENANT_ID: "org_test",
  drovrApiKeyForTenant: () => "key",
}));
vi.mock("@/lib/subscriber-marketing/drovr-unsubscribe-page", () => ({
  resolveDrovrApiBaseUrl: () => "https://drovr.test",
}));
vi.mock("@/lib/subscriber-marketing/drovr-suppression-pull-live", () => ({
  createDrizzleSuppressionPullStore: () => ({
    readLastRuns: mocks.readLastRuns,
    countWritten: mocks.countWritten,
    writeLastRun: mocks.writeLastRun,
    writeStops: mocks.writeStops,
    removePulled: mocks.removePulled,
    readContacts: async (ids: string[]) =>
      new Map(
        ids.map((id) => [
          id,
          {
            providerIdentityId: "pi",
            signals:
              id === "copied"
                ? [
                    {
                      kind: "unsubscribed",
                      at: "2026-12-25T00:00:00.000Z",
                      pulledId: "e1",
                    },
                  ]
                : [],
          },
        ]),
      ),
  }),
  readDrovrSuppressions: ({ at }: { at: unknown }) => mocks.readPage(at),
}));

await import("./drovr-suppression-pull");
const [pull] = mocks.created;

const page = (
  contactId: string,
  nextCursor: string | null,
  lifted = false,
) => ({
  ok: true,
  page: {
    suppressions: [
      {
        contactId,
        reason: "unsubscribed",
        scope: "all",
        lifted,
        createdAt: "2026-12-25T00:00:00.000Z",
        source: "page",
      },
    ],
    nextCursor,
  },
});
const steps: string[] = [];
const run = () =>
  pull!.handler({
    step: {
      run: (id: string, work: () => Promise<unknown>) => {
        steps.push(id);
        return work();
      },
    },
  });

beforeEach(() => {
  vi.clearAllMocks();
  steps.length = 0;
  delete mocks.env.AIH_DROVR_SUPPRESSION_PULL_LIMIT;
  delete mocks.env.AIH_DROVR_SUPPRESSION_PULL_SKIP;
});

it("runs hourly, one at a time", () => {
  expect(pull?.trigger).toEqual({ cron: "TZ=UTC 20 * * * *" });
  expect(pull?.config).toMatchObject({
    concurrency: [{ limit: 1 }],
    singleton: { mode: "skip" },
  });
});

it("reads to the end from one start, then notes when it began", async () => {
  const before = Date.now();
  mocks.readLastRuns.mockResolvedValueOnce({
    any: "2026-12-26T10:00:00.000Z",
    full: new Date(before).toISOString(),
  });
  mocks.readPage
    .mockResolvedValueOnce(page("c1", "s1-1"))
    .mockResolvedValueOnce(page("c2", null));
  expect(await run()).toMatchObject({ rows: 2, stopped: 2 });
  const since = "2026-12-19T10:00:00.000Z";
  expect(mocks.readPage.mock.calls).toEqual([
    [{ since }],
    [{ since, cursor: "s1-1" }],
  ]);
  expect(steps).toEqual(["start", "page-1", "page-2", "finish"]);
  expect(mocks.writeStops).toHaveBeenCalledTimes(2);
  const [[startedAt, full]] = mocks.writeLastRun.mock.calls as unknown as [
    [string, boolean],
  ];
  expect(Date.parse(startedAt)).toBeGreaterThanOrEqual(before);
  expect(full).toBe(false);
  // Every row names its run.
  for (const call of mocks.writeStops.mock.calls as unknown[][])
    expect(call[1]).toBe(startedAt);
  expect(mocks.log.info).toHaveBeenCalledTimes(1);
  expect(mocks.log.warn).not.toHaveBeenCalled();
});

it("notes a run from the start as one", async () => {
  mocks.readPage.mockResolvedValueOnce(page("c1", null));
  await run();
  expect(mocks.writeLastRun).toHaveBeenCalledWith(expect.any(String), true);
});

it("ends at the limit and isn't noted, so the rest is read later", async () => {
  mocks.env.AIH_DROVR_SUPPRESSION_PULL_LIMIT = "1";
  mocks.readPage.mockResolvedValue(page("c1", "s1-1"));
  expect(await run()).toMatchObject({ limit: 1, written: 1 });
  expect(steps).toEqual(["start", "page-1"]);
  mocks.countWritten.mockResolvedValueOnce(1);
  expect(await run()).toMatchObject({ written: 0 });
  expect(mocks.writeStops).toHaveBeenCalledTimes(1);
  expect(mocks.writeLastRun).not.toHaveBeenCalled();
});

it("deletes its rows for a lifted stop", async () => {
  mocks.readPage.mockResolvedValueOnce(page("copied", null, true));
  expect(await run()).toMatchObject({ lifted: 1, removed: 1, written: 0 });
  expect(mocks.removePulled).toHaveBeenCalledWith(["e1"]);
});

it("leaves out the stops it is told to, and nothing if it can't tell", async () => {
  mocks.env.AIH_DROVR_SUPPRESSION_PULL_SKIP = "c1@2026-12-25T00:00:00.000Z";
  mocks.readPage.mockResolvedValueOnce(page("c1", null));
  expect(await run()).toMatchObject({ skipped: 1, written: 0 });

  mocks.env.AIH_DROVR_SUPPRESSION_PULL_SKIP = "c1";
  await expect(run()).rejects.toThrow("id@date");
});

it("writes nothing when the limit can't be read", async () => {
  mocks.env.AIH_DROVR_SUPPRESSION_PULL_LIMIT = "1OO";
  await expect(run()).rejects.toThrow("whole number");
  expect(steps).toEqual([]);
});

it("starts from the same place again when a page fails", async () => {
  mocks.readPage
    .mockResolvedValueOnce(page("c1", "s1-1"))
    .mockResolvedValueOnce({ ok: false, reason: "drovr answered 503" });
  await expect(run()).rejects.toThrow("drovr answered 503");
  expect(mocks.writeLastRun).not.toHaveBeenCalled();
});
