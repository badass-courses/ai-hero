import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import type { db as liveDatabase } from "@/db";
import { preserveQueryResultShape } from "@/db/mysql-query-client";
import * as databaseSchema from "@/db/schema";
import { drizzle } from "drizzle-orm/mysql2";
import mysql, { type Pool } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { validateMySqlIntegrationServerUrl } from "../team-purchase-mysql-test-guard";
import { activeContactStops, CONTACT_STOP_EVENT_TYPES } from "./contact-stop-rule";
import { createDrizzleBackfillScan } from "./contact-sync-backfill-drizzle";
import {
  suppressionPullSince,
  DROVR_SUPPRESSION_PULL_START,
  pullSuppressionPage,
  type DrovrSuppression,
} from "./drovr-suppression-pull";
import { createDrizzleSuppressionPullStore } from "./drovr-suppression-pull-live";

const serverUrl = process.env.AIH_EVERGREEN_JOURNEY_MYSQL_TEST_SERVER_URL;
const integration = describe.skipIf(!serverUrl);

integration("drovr's stops in our records, on MySQL", () => {
  let server: Pool | undefined;
  let pool: Pool;
  let name: string | undefined;
  let database: typeof liveDatabase;

  beforeAll(async () => {
    if (!serverUrl || process.env.CI !== "true")
      throw new Error("Explicit disposable CI server required");
    const safe = validateMySqlIntegrationServerUrl(serverUrl, {
      nodeEnv: process.env.NODE_ENV,
      vercelEnv: process.env.VERCEL_ENV,
    });
    server = mysql.createPool({ uri: safe.toString(), timezone: "Z" });
    name = `aih_drovr_stops_test_${randomUUID().replaceAll("-", "")}`;
    await server.query(
      `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
    const target = new URL(safe);
    target.pathname = `/${name}`;
    pool = mysql.createPool({
      uri: target.toString(),
      timezone: "Z",
      multipleStatements: true,
    });
    const acquire = pool.getConnection.bind(pool);
    pool.getConnection = (async () =>
      preserveQueryResultShape(await acquire())) as typeof pool.getConnection;
    for (const migration of [
      "20260504_ai_hero_subscriber_marketing_gate_a.sql",
      "20260926_ai_hero_contact_sync.sql",
      "20260926_ai_hero_contact_profile_hash.sql",
      "20260927_ai_hero_contact_profile_ack.sql",
    ])
      await pool.query(
        await fs.readFile(new URL(`../../db/migrations/${migration}`, import.meta.url), "utf8"),
      );
    // SAFETY: the same schema and driver as the app, on a throwaway database.
    database = drizzle(pool, {
      schema: databaseSchema,
      mode: "default",
    }) as unknown as typeof liveDatabase;
  });

  afterAll(async () => {
    await pool?.end();
    if (server && name) await server.query(`DROP DATABASE \`${name}\``);
    await server?.end();
  });

  beforeEach(async () => {
    for (const table of [
      "ContactEvent",
      "ContactSyncCursor",
      "ContactProfileVersion",
      "ProviderIdentity",
      "Contact",
    ])
      await pool.query(`DELETE FROM AI_${table}`);
    for (const id of ["c1", "c2", "c3"]) {
      await pool.query(
        `INSERT INTO AI_Contact (id, email, lifecycle, isProvisional) VALUES (?, ?, 'new', 0)`,
        [id, `${id}@example.test`],
      );
      await pool.query(
        `INSERT INTO AI_ProviderIdentity (id, contactId, provider, externalId, evidence) VALUES (?, ?, 'kit', ?, '{}')`,
        [`pi-${id}`, id, `kit-${id}`],
      );
    }
  });

  const stop = (
    contactId: string,
    createdAt: string,
    over: Partial<DrovrSuppression> = {},
  ): DrovrSuppression => ({
    contactId,
    reason: "unsubscribed",
    scope: "all",
    lifted: false,
    createdAt,
    source: "tenant-event",
    ...over,
  });

  const RUN = "2026-12-26T10:20:00.123Z";
  const pullWith = async (
    options: { run?: string; limit?: number },
    ...suppressions: DrovrSuppression[]
  ) => {
    const store = createDrizzleSuppressionPullStore(database);
    const { counts } = await pullSuppressionPage(
      {
        readPage: async () => ({
          ok: true,
          page: { suppressions, nextCursor: null },
        }),
        readContacts: store.readContacts,
        writeStops: (stops) => store.writeStops(stops, options.run ?? RUN),
        removePulled: (ids) => store.removePulled(ids),
        countWritten: store.countWritten,
      },
      { since: "2026-09-01T00:00:00.000Z" },
      { limit: options.limit },
    );
    return counts;
  };
  const pull = (...suppressions: DrovrSuppression[]) => pullWith({}, ...suppressions);

  const resubscribed = (contactId: string, at: string) =>
    pool.query(
      `INSERT INTO AI_ContactEvent (id, contactId, providerIdentityId, provider, providerEventId, providerReference, eventType, semanticIdempotencyKey, privacyLevel, identityEvidence, payloadSummary, schemaVersion, occurredAt, createdAt)
       VALUES ('lift', ?, 'pi', 'ai-hero', 'lift', 'ref', 'contact.resubscribed', 'lift', 'internal', '{}', '{}', 1, ?, ?)`,
      [contactId, new Date(at), new Date(at)],
    );

  const events = async () => {
    const [rows] = await pool.query(
      `SELECT contactId, eventType, occurredAt, providerIdentityId FROM AI_ContactEvent WHERE eventType <> 'contact.resubscribed' ORDER BY occurredAt, eventType DESC`,
    );
    return (rows as { contactId: string; occurredAt: Date }[]).map(
      (row) => `${row.contactId} ${row.occurredAt.toISOString().slice(0, 10)}`,
    );
  };

  it("writes a stop once, and again only after a sign-up in between", async () => {
    const first = stop("c1", "2026-10-04T10:00:00.250Z");
    expect(await pull(first, stop("unknown", first.createdAt))).toMatchObject({
      stopped: 1,
      unknownContact: 1,
    });
    expect(await pull(first)).toMatchObject({ stopped: 0, alreadyStopped: 1 });

    await resubscribed("c1", "2026-11-01T00:00:00.000Z");
    expect(await pull(first)).toMatchObject({
      stopped: 0,
      resubscribedSince: 1,
    });
    const second = stop("c1", "2026-12-01T00:00:00.000Z");
    expect(await pull(second)).toMatchObject({ stopped: 1 });
    expect(await pull(second)).toMatchObject({ alreadyStopped: 1 });
    expect(await events()).toEqual(["c1 2026-10-04", "c1 2026-12-01"]);
  });

  it("writes the same page twice as one row", async () => {
    const { writeStops } = createDrizzleSuppressionPullStore(database);
    const stops = [
      { ...stop("c1", "2026-10-04T10:00:00.000Z"), providerIdentityId: "p" },
      { ...stop("c2", "2026-10-05T10:00:00.000Z"), providerIdentityId: "p" },
    ];
    await writeStops(stops, RUN);
    await writeStops(stops, RUN);
    expect(await events()).toEqual(["c1 2026-10-04", "c2 2026-10-05"]);
  });

  it("keeps a bounce a sign-up can't lift, and tells it from an opt-out", async () => {
    const at = "2026-10-04T10:00:00.000Z";
    await pull(stop("c1", at), stop("c2", at, { reason: "complained" }));
    // drovr keeps the date when an opt-out turns out to bounce.
    expect(await pull(stop("c1", at, { reason: "bounced" }))).toMatchObject({
      written: 1,
      bounceAdded: 1,
    });
    await resubscribed("c1", "2026-11-01T00:00:00.000Z");
    const ours = await createDrizzleSuppressionPullStore(database).readContacts(["c1", "c2"]);
    expect(activeContactStops(ours.get("c1")!.signals)).toEqual({
      unsubscribed: false,
      bounced: true,
      complained: false,
    });
    expect(activeContactStops(ours.get("c2")!.signals)).toMatchObject({
      unsubscribed: false,
      complained: true,
    });
  });

  it("is never read back out for drovr", async () => {
    const at = "2026-10-04T10:00:00.000Z";
    await pull(
      stop("c1", at),
      stop("c2", at, { reason: "bounced" }),
      stop("c3", at, { reason: "complained" }),
    );
    const readRows = createDrizzleBackfillScan(database);
    for (const eventType of CONTACT_STOP_EVENT_TYPES)
      expect(await readRows({ eventType, limit: 10 })).toEqual([]);
  });

  it("writes no more than the limit in all, over runs and retries", async () => {
    const stops = ["c1", "c2", "c3"].map((id) => stop(id, "2026-10-04T10:00:00.000Z"));
    for (const stopped of [3, 2])
      expect(await pullWith({ limit: 2 }, ...stops)).toMatchObject({
        written: 1,
        stopped,
      });
    expect(await pullWith({ limit: 2 }, ...stops)).toMatchObject({
      written: 0,
    });
    expect(await pull(...stops)).toMatchObject({
      written: 1,
      alreadyStopped: 2,
    });
  });

  const ownStop = (contactId: string, at: string) =>
    pool.query(
      `INSERT INTO AI_ContactEvent (id, contactId, providerIdentityId, provider, providerEventId, providerReference, eventType, semanticIdempotencyKey, privacyLevel, identityEvidence, payloadSummary, schemaVersion, occurredAt)
       VALUES (?, ?, 'pi', 'kit', ?, 'kit:email-preference:newsletter', 'contact.unsubscribed', ?, 'internal', '{}', '{}', 1, ?)`,
      [`own-${contactId}`, contactId, `own-${contactId}`, `own-${contactId}`, new Date(at)],
    );

  it("discovers yesterday's missed lift without removing a concurrent stop", async () => {
    const at = "2026-10-04T10:00:00.000Z";
    await pull(stop("c1", at));
    const since = suppressionPullSince({ any: RUN, full: RUN }, "2026-12-27T10:20:00.123Z");
    expect(since).toBe(DROVR_SUPPRESSION_PULL_START);
    const store = createDrizzleSuppressionPullStore(database);
    await pullSuppressionPage(
      {
        ...store,
        readPage: async () => ({
          ok: true,
          page: { suppressions: [stop("c1", at, { lifted: true })], nextCursor: null },
        }),
        writeStops: async () => {
          throw Error();
        },
        removePulled: async (ids) => {
          await ownStop("c1", "2026-12-27T10:21:00.000Z");
          return store.removePulled(ids);
        },
      },
      { since },
      {},
    );
    expect(await events()).toEqual(["c1 2026-12-27"]);
  });
  it("counts only stale confirmed unstopped versions and rotates past refused profiles", async () => {
    const { findWaitingProfiles, rememberRequests, evidenceQuery } =
      await import("./waiting-profiles");
    // 60 stale, one accepted, one fresh, one unconfirmed and one stopped.
    for (let n = 0; n < 64; n++) {
      const id = "reader-" + n;
      await pool.query(
        "INSERT INTO AI_ContactProfileVersion (contactId,profileVersion,acknowledgedVersion,updatedAt) VALUES (?,2,?,?)",
        [
          id,
          n === 60 ? 2 : n === 61 ? 1 : null,
          new Date(Date.parse(RUN) - (n === 61 ? 3600000 : 4 * 86_400_000 + n * 1000)),
        ],
      );
      if (n !== 62)
        await pool.query(
          `INSERT INTO AI_ContactEvent (id,contactId,providerIdentityId,provider,providerEventId,providerReference,eventType,semanticIdempotencyKey,privacyLevel,identityEvidence,payloadSummary,schemaVersion,occurredAt)
VALUES (?,?,'pi','ai-hero',?,'ref','skills-newsletter.confirmed',?,'internal','{}','{}',1,?)`,
          [id, id, id, id, new Date(RUN)],
        );
    }
    await ownStop("reader-63", RUN);
    const query = evidenceQuery(database, ["reader-1", "reader-2"]).toSQL();
    const [plan] = await pool.query("EXPLAIN " + query.sql, query.params);
    expect(plan).toMatchObject([{ key: "ContactEvent_contactId_idx", type: "range" }]);
    const first = await findWaitingProfiles(database, RUN, 13);
    expect(first).toMatchObject({ count: 60, newCount: 0, level: "info" });
    expect(first.contactIds).toHaveLength(20);
    expect((await evidenceQuery(database, ["reader-1"]))[0]?.occurredAt).toBeInstanceOf(Date);
    await pool.query(
      "UPDATE AI_ContactProfileVersion SET updatedAt=? WHERE contactId='reader-61'",
      [new Date(Date.parse(RUN) - 2.5 * 86_400_000)],
    );
    const mixed = await findWaitingProfiles(database, RUN);
    expect(mixed).toMatchObject({ count: 61, newCount: 1, level: "error", ids: first.ids });
    expect(mixed.contactIds).toHaveLength(20);
    expect(mixed.contactIds[0]).toBe("reader-61");
    expect(first.ids).toEqual(Array.from({ length: 50 }, (_, i) => "reader-" + (59 - i)));
    await pool.query(
      "UPDATE AI_ContactProfileVersion SET acknowledgedVersion=2 WHERE contactId='reader-61'",
    );
    await rememberRequests(database, RUN, first.ids);
    expect((await findWaitingProfiles(database, RUN)).ids).toEqual([]);
    const next = await findWaitingProfiles(database, "2026-12-27T10:20:00.123Z");
    expect(next.ids).toEqual(Array.from({ length: 10 }, (_, i) => "reader-" + (9 - i)));
    expect((await findWaitingProfiles(database, "2027-01-02T10:20:00.123Z")).ids).toEqual(
      first.ids,
    );
  });
  it("follows a lift at drovr, and leaves a stop of our own", async () => {
    const at = "2026-10-04T10:00:00.000Z";
    await pull(stop("c1", at), stop("c2", at), stop("c3", at));
    await ownStop("c2", "2026-10-06T00:00:00.000Z");
    const lifts = [stop("c1", at, { lifted: true }), stop("c2", at, { lifted: true })];
    expect(await pull(...lifts, stop("c3", at))).toMatchObject({
      removed: 2,
      liftedButStopped: 1,
      alreadyStopped: 1,
    });
    expect(await events()).toEqual(["c3 2026-10-04", "c2 2026-10-06"]);
    expect(await pull(...lifts)).toMatchObject({ removed: 0 });

    // Stopped again after the lift: a new date, a new row.
    expect(await pull(stop("c1", "2026-12-01T00:00:00.000Z"))).toMatchObject({
      written: 1,
    });
  });

  it("gives back one group whole, and never another's stop", async () => {
    const store = createDrizzleSuppressionPullStore(database);
    const at = "2026-10-20T10:00:00.000Z";
    const wrong = "list-import:2026-10-20/a";
    await pull(stop("c1", at), stop("c2", at, { source: wrong }));
    await pullWith({ run: "2026-12-26T11:20:00.000Z" }, stop("c3", at, { source: null }));
    await pool.query(
      `INSERT INTO AI_ContactEvent (id, contactId, providerIdentityId, provider, providerEventId, providerReference, eventType, semanticIdempotencyKey, privacyLevel, identityEvidence, payloadSummary, schemaVersion, occurredAt)
       VALUES ('page', 'c2', 'pi', 'ai-hero', 'page', 'contact:unsubscribe-page', 'contact.unsubscribed', 'page', 'internal', '{}', '{}', 1, ?)`,
      [new Date(at)],
    );

    expect(await store.countWritten()).toBe(3);
    expect((await store.readPulled()).map((row) => row.source).sort()).toEqual([
      wrong,
      "tenant-event",
      "unknown",
    ]);
    const run = await store.readPulled(RUN);
    expect(run.map((row) => row.run)).toEqual([RUN, RUN]);

    const ids = run.filter((row) => row.source === wrong).map(({ id }) => id);
    const failing = async () => {
      throw new Error("disk full");
    };
    await expect(store.removePulled(ids, failing)).rejects.toThrow("disk full");
    expect(await store.countWritten()).toBe(3);

    const kept: unknown[] = [];
    const removed = await store.removePulled([...ids, "page"], async (rows) => {
      kept.push(...rows);
    });
    expect(removed).toBe(1);
    expect(kept).toMatchObject([{ contactId: "c2", semanticIdempotencyKey: expect.any(String) }]);
    expect((await events()).sort()).toEqual(["c1 2026-10-20", "c2 2026-10-20", "c3 2026-10-20"]);
  });

  it("remembers when the last runs started", async () => {
    const store = createDrizzleSuppressionPullStore(database);
    expect(await store.readLastRuns()).toEqual({});
    await store.writeLastRun("2026-12-26T10:00:00.000Z", true);
    await store.writeLastRun("2026-12-26T11:00:00.000Z", false);
    expect(await store.readLastRuns()).toEqual({
      any: "2026-12-26T11:00:00.000Z",
      full: "2026-12-26T10:00:00.000Z",
    });
  });
});
