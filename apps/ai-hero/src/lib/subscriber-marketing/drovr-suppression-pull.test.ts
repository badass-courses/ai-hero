import { describe, expect, it, vi } from "vitest";

import {
  DROVR_SUPPRESSION_PULL_START,
  planPulledStops,
  pullSuppressionPage,
  suppressionPageOf,
  suppressionPullLimit,
  suppressionPullSince,
  suppressionPullSkip,
  type DrovrSuppression,
  type DrovrSuppressionRead,
  type PulledContact,
} from "./drovr-suppression-pull";
import {
  readDrovrSuppressions,
  suppressionsUrl,
} from "./drovr-suppression-pull-live";

const row = (over: Partial<DrovrSuppression> = {}): DrovrSuppression => ({
  contactId: "c1",
  reason: "unsubscribed",
  scope: "all",
  lifted: false,
  createdAt: "2026-11-08T01:00:00.000Z",
  source: "tenant-event",
  ...over,
});
const contactWith = (...signals: PulledContact["signals"]): PulledContact => ({
  providerIdentityId: "pi1",
  signals,
});
const stopped = (at: string) => ({ kind: "unsubscribed", at }) as const;
const lifted = (at: string) => ({ kind: "resubscribed", at }) as const;

const plan = (contact: PulledContact | undefined, over = {}) => {
  const { stops, counts } = planPulledStops(
    [row(over)],
    new Map(contact ? [["c1", contact]] : []),
  );
  const { rows, ...rest } = counts;
  expect(rows).toBe(1);
  return {
    stops: stops.length,
    counts: Object.fromEntries(Object.entries(rest).filter(([, n]) => n > 0)),
  };
};

describe("what a stop at drovr changes with us", () => {
  it("is a stop for a contact we still call subscribed", () => {
    expect(
      planPulledStops([row()], new Map([["c1", contactWith()]])).stops,
    ).toEqual([{ ...row(), providerIdentityId: "pi1" }]);
    expect(plan(contactWith())).toEqual({ stops: 1, counts: { stopped: 1 } });
  });

  it.each<[string, PulledContact]>([
    ["unsubscribed", contactWith(stopped("2026-10-01T00:00:00.000Z"))],
    [
      "bounced",
      contactWith({ kind: "bounced", at: "2026-10-01T00:00:00.000Z" }),
    ],
  ])("is nothing for one we already hold as %s", (_, contact) => {
    expect(plan(contact)).toEqual({ stops: 0, counts: { alreadyStopped: 1 } });
  });

  it.each(["bounced", "complained"] as const)(
    "is %s on top of an unsubscribe, even one a sign-up lifted",
    (reason) => {
      const once = stopped("2026-10-01T00:00:00.000Z");
      expect(plan(contactWith(once), { reason })).toEqual({
        stops: 1,
        counts: { bounceAdded: 1 },
      });
      const again = lifted("2026-12-01T00:00:00.000Z");
      expect(plan(contactWith(once, again), { reason })).toEqual({
        stops: 1,
        counts: { stopped: 1 },
      });
      for (const kind of ["bounced", "complained"] as const)
        expect(
          plan(contactWith({ kind, at: once.at }, again), { reason }),
        ).toEqual({ stops: 0, counts: { alreadyStopped: 1 } });
    },
  );

  it("is a second stop after a sign-up, and nothing before one", () => {
    const signedUpAgain = (at: string) =>
      contactWith(stopped("2026-10-01T00:00:00.000Z"), lifted(at));
    expect(plan(signedUpAgain("2026-11-01T00:00:00.000Z"))).toEqual({
      stops: 1,
      counts: { stopped: 1 },
    });
    expect(plan(signedUpAgain("2026-11-09T00:00:00.000Z"))).toEqual({
      stops: 0,
      counts: { resubscribedSince: 1 },
    });
  });

  it("is nothing for a course stop, a lift, or a contact we can't place", () => {
    expect(
      plan(contactWith(), { scope: "course:value-path-skills-course" }),
    ).toEqual({ stops: 0, counts: { courseScope: 1 } });
    expect(plan(contactWith(), { lifted: true })).toEqual({
      stops: 0,
      counts: { lifted: 1 },
    });
    expect(plan(undefined)).toEqual({
      stops: 0,
      counts: { unknownContact: 1 },
    });
    expect(plan({ signals: [] })).toEqual({
      stops: 0,
      counts: { noIdentity: 1 },
    });
  });

  it("takes its own rows out once drovr lifts the stop, and no others", () => {
    const at = "2026-10-01T00:00:00.000Z";
    const own = stopped(at);
    const pulled = [
      { ...stopped(at), pulledId: "e1" },
      { kind: "bounced", at, pulledId: "e2" } as const,
    ];
    const removes = (...signals: PulledContact["signals"]) => {
      const { remove, counts } = planPulledStops(
        [row({ lifted: true })],
        new Map([["c1", contactWith(...signals)]]),
      );
      return [remove, counts.liftedButStopped];
    };
    expect(removes(...pulled)).toEqual([["e1", "e2"], 0]);
    expect(removes(own, ...pulled)).toEqual([["e1", "e2"], 1]);
    expect(removes(own)).toEqual([[], 1]);
    expect(
      planPulledStops([row()], new Map([["c1", contactWith(...pulled)]]))
        .remove,
    ).toEqual([]);
  });

  it("leaves out a stop on the list, not a later or a harder one", () => {
    const skip = suppressionPullSkip(`c0@2026-11-01, c1@${row().createdAt}\n`);
    const counted = (over = {}) => {
      const { stops, counts } = planPulledStops(
        [row(over)],
        new Map([["c1", contactWith()]]),
        skip,
      );
      return [stops.length, counts.skipped];
    };
    expect(counted()).toEqual([0, 1]);
    expect(counted({ createdAt: "2026-12-27T00:00:00.000Z" })).toEqual([1, 0]);
    expect(counted({ reason: "bounced" })).toEqual([1, 0]);
    expect(suppressionPullSkip(undefined).size).toBe(0);
    for (const bad of ["c1", "c1@", "@2026-11-01", "c1@soon"])
      expect(() => suppressionPullSkip(bad)).toThrow("id@date");
  });
});

describe("one page", () => {
  const run = (read: DrovrSuppressionRead, limit?: number, before = 0) => {
    const writeStops = vi.fn(async (_: unknown) => {});
    const removePulled = vi.fn(async (ids: readonly string[]) => ids.length);
    return {
      writeStops,
      removePulled,
      result: pullSuppressionPage(
        {
          readPage: async () => read,
          readContacts: async (ids) =>
            new Map(
              ids.map((id) => [
                id,
                id === "copied"
                  ? contactWith({
                      ...stopped("2026-10-01T00:00:00.000Z"),
                      pulledId: "e1",
                    })
                  : contactWith(),
              ]),
            ),
          writeStops,
          removePulled,
          countWritten: async () => before,
        },
        { since: DROVR_SUPPRESSION_PULL_START },
        { limit },
      ),
    };
  };

  it("writes its stops and hands on the cursor", async () => {
    const { writeStops, result } = run({
      ok: true,
      page: { suppressions: [row()], nextCursor: "s1-9" },
    });
    expect(await result).toMatchObject({
      counts: { rows: 1, stopped: 1, written: 1 },
      nextCursor: "s1-9",
    });
    expect(writeStops).toHaveBeenCalledWith([
      { ...row(), providerIdentityId: "pi1" },
    ]);
  });

  it("deletes its rows for a lifted stop, whatever the limit", async () => {
    for (const limit of [undefined, 0]) {
      const { writeStops, removePulled, result } = run(
        {
          ok: true,
          page: {
            suppressions: [row({ contactId: "copied", lifted: true })],
            nextCursor: null,
          },
        },
        limit,
      );
      expect((await result).counts).toMatchObject({ lifted: 1, removed: 1 });
      expect(removePulled).toHaveBeenCalledWith(["e1"]);
      expect(writeStops).not.toHaveBeenCalled();
    }
  });

  it("stops at the limit, counting the rows already there", async () => {
    const read: DrovrSuppressionRead = {
      ok: true,
      page: {
        suppressions: ["a", "b", "c"].map((contactId) => row({ contactId })),
        nextCursor: "s1-9",
      },
    };
    const pages = [
      { limit: 300, before: 0, ids: ["a", "b", "c"], next: "s1-9" },
      { limit: 300, before: 297, ids: ["a", "b", "c"], next: null },
      { limit: 300, before: 298, ids: ["a", "b"], next: null },
      { limit: 300, before: 300, ids: [], next: null },
      // One from each page.
      { limit: 100, before: 0, ids: ["a"], next: "s1-9" },
      { limit: 0, before: 0, ids: [], next: null },
    ];
    for (const { limit, before, ids, next } of pages) {
      const { writeStops, result } = run(read, limit, before);
      expect(await result).toMatchObject({
        counts: { stopped: 3, written: ids.length },
        nextCursor: next,
      });
      expect(
        writeStops.mock.calls.flatMap(([stops]) =>
          (stops as DrovrSuppression[]).map((stop) => stop.contactId),
        ),
      ).toEqual(ids);
    }
  });

  it("fails when drovr can't be read, so the run is tried again", async () => {
    const { writeStops, result } = run({
      ok: false,
      reason: "drovr answered 503",
    });
    await expect(result).rejects.toThrow("drovr answered 503");
    expect(writeStops).not.toHaveBeenCalled();
  });
});

describe("where a run starts", () => {
  const any = "2026-12-26T10:00:00.000Z";
  const now = "2026-12-26T11:00:00.000Z";

  it("is drovr's first stop, then a week before the last run", () => {
    expect(suppressionPullSince({}, now)).toBe(DROVR_SUPPRESSION_PULL_START);
    expect(suppressionPullSince({ any }, now)).toBe(
      DROVR_SUPPRESSION_PULL_START,
    );
    expect(
      suppressionPullSince({ any, full: "2026-12-19T11:00:01.000Z" }, now),
    ).toBe("2026-12-19T10:00:00.000Z");
  });

  it("is the first stop again once a week", () => {
    expect(
      suppressionPullSince({ any, full: "2026-12-19T11:00:00.000Z" }, now),
    ).toBe(DROVR_SUPPRESSION_PULL_START);
  });
});

describe("the limit", () => {
  it("is a whole number or none, and never a guess", () => {
    expect(suppressionPullLimit(undefined)).toBeUndefined();
    expect(suppressionPullLimit(" ")).toBeUndefined();
    expect(suppressionPullLimit("100 ")).toBe(100);
    expect(suppressionPullLimit("0")).toBe(0);
    for (const bad of ["100k", "-1", "1.5", "all"])
      expect(() => suppressionPullLimit(bad)).toThrow("whole number");
  });
});

describe("suppressionPageOf", () => {
  it("reads a page", () => {
    expect(
      suppressionPageOf({
        suppressions: [{ ...row(), journeyId: null, liftedAt: null }],
        nextCursor: null,
      }),
    ).toEqual({ suppressions: [row()], nextCursor: null });
    expect(
      suppressionPageOf({
        suppressions: [{ ...row(), source: null }],
        nextCursor: null,
      })?.suppressions[0]?.source,
    ).toBeNull();
  });

  it("refuses the whole page when one row is unreadable", () => {
    for (const bad of [
      { ...row(), lifted: undefined },
      { ...row(), reason: "other" },
      { ...row(), createdAt: "soon" },
      null,
    ])
      expect(
        suppressionPageOf({ suppressions: [row(), bad], nextCursor: null }),
      ).toBeUndefined();
    expect(suppressionPageOf({ suppressions: [row()] })).toBeUndefined();
  });
});

describe("drovr's list", () => {
  const since = "2026-12-19T10:00:00.000Z";
  const config = { baseUrl: "https://drovr.test/", apiKey: "k" };

  it("asks for account-wide stops with the same start on every page", () => {
    const first = new URL(suppressionsUrl(config.baseUrl, { since }));
    expect(first.pathname).toBe("/suppressions");
    expect(Object.fromEntries(first.searchParams)).toEqual({
      scope: "all",
      limit: "1000",
      since,
    });
    const next = new URL(
      suppressionsUrl(config.baseUrl, { since, cursor: "s1-9" }),
    );
    expect(Object.fromEntries(next.searchParams)).toMatchObject({
      since,
      cursor: "s1-9",
    });
  });

  const read = (response: () => Promise<Response>) => {
    const fetcher = vi.fn(response);
    return {
      fetcher,
      result: readDrovrSuppressions({ at: { since }, config, fetcher }),
    };
  };

  it("reads a page with the bearer key", async () => {
    const { fetcher, result } = read(async () =>
      Response.json({ suppressions: [row()], nextCursor: null }),
    );
    expect(await result).toEqual({
      ok: true,
      page: { suppressions: [row()], nextCursor: null },
    });
    expect(fetcher).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer k" }),
      }),
    );
  });

  it("fails on a refusal, an unknown shape and a broken connection", async () => {
    expect(
      await read(async () => new Response("", { status: 503 })).result,
    ).toEqual({ ok: false, status: 503, reason: "drovr answered 503" });
    expect(await read(async () => Response.json({})).result).toMatchObject({
      ok: false,
    });
    expect(
      await read(async () => {
        throw new Error("reset");
      }).result,
    ).toEqual({ ok: false, reason: "reset" });
  });
});
