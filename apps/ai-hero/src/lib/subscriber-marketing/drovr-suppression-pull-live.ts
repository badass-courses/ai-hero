import type { db as liveDatabase } from "@/db";
import { contactSyncCursor } from "@/db/contact-sync-schema";
import { contact, contactEvent, providerIdentity } from "@/db/schema";
import { and, count, eq, inArray, like, min, sql } from "drizzle-orm";

import {
  CONTACT_BOUNCED_EVENT_TYPE,
  CONTACT_COMPLAINED_EVENT_TYPE,
  CONTACT_STOP_EVENT_TYPES,
  CONTACT_STOP_RULE_EVENT_TYPES,
  CONTACT_UNSUBSCRIBED_EVENT_TYPE,
  stopSignalOfEvent,
} from "./contact-stop-rule";
import {
  DROVR_SCOPE_ALL,
  DROVR_SUPPRESSION_SOURCE_PREFIX,
  PULLED_STOP_REFERENCE_PREFIX,
  SUPPRESSION_PULL_PAGE_LIMIT,
  suppressionPageOf,
  type DrovrSuppressionRead,
  type DrovrSuppressionReason,
  type PulledContact,
  type PulledStop,
  type SuppressionPullLastRuns,
  type SuppressionPullPosition,
} from "./drovr-suppression-pull";
import { CONTACT_EVENT_SCHEMA_VERSION } from "./types";

/** ContactSyncCursor rows of its own: when the last complete runs started. */
export const SUPPRESSION_PULL_LAST_RUN_NAME = "drovr-stops";
export const SUPPRESSION_PULL_LAST_FULL_NAME = "drovr-stops:full";

const EVENT_TYPE_OF_REASON = {
  unsubscribed: CONTACT_UNSUBSCRIBED_EVENT_TYPE,
  bounced: CONTACT_BOUNCED_EVENT_TYPE,
  complained: CONTACT_COMPLAINED_EVENT_TYPE,
} as const satisfies Record<DrovrSuppressionReason, string>;

/** The pull's own rows, on the (eventType, providerReference) index. */
const pulledStops = (run = "") =>
  and(
    inArray(contactEvent.eventType, [...CONTACT_STOP_EVENT_TYPES]),
    like(
      contactEvent.providerReference,
      `${PULLED_STOP_REFERENCE_PREFIX}${run && `${run}/`}%`,
    ),
  );

export function suppressionsUrl(
  baseUrl: string,
  at: SuppressionPullPosition,
): string {
  const params = new URLSearchParams({
    scope: DROVR_SCOPE_ALL,
    limit: String(SUPPRESSION_PULL_PAGE_LIMIT),
    since: at.since,
    ...(at.cursor ? { cursor: at.cursor } : {}),
  });
  return `${baseUrl.replace(/\/+$/, "")}/suppressions?${params.toString()}`;
}

/** drovr's `GET /suppressions`, one page. Anything unexpected is a failure. */
export async function readDrovrSuppressions(args: {
  at: SuppressionPullPosition;
  config: { baseUrl: string; apiKey: string };
  fetcher?: typeof fetch;
  timeoutMs?: number;
}): Promise<DrovrSuppressionRead> {
  const { baseUrl, apiKey } = args.config;
  try {
    const response = await (args.fetcher ?? fetch)(
      suppressionsUrl(baseUrl, args.at),
      {
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(args.timeoutMs ?? 15_000),
      },
    );
    if (response.status !== 200)
      return {
        ok: false,
        status: response.status,
        reason: `drovr answered ${response.status}`,
      };
    const page = suppressionPageOf(await response.json());
    return page
      ? { ok: true, page }
      : { ok: false, reason: "drovr answered an unknown suppressions shape" };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export function createDrizzleSuppressionPullStore(db: typeof liveDatabase) {
  return {
    async readLastRuns(): Promise<SuppressionPullLastRuns> {
      const rows = await db
        .select({
          name: contactSyncCursor.name,
          cursor: contactSyncCursor.cursor,
        })
        .from(contactSyncCursor)
        .where(
          inArray(contactSyncCursor.name, [
            SUPPRESSION_PULL_LAST_RUN_NAME,
            SUPPRESSION_PULL_LAST_FULL_NAME,
          ]),
        );
      const at = new Map(rows.map((row) => [row.name, row.cursor]));
      return {
        any: at.get(SUPPRESSION_PULL_LAST_RUN_NAME),
        full: at.get(SUPPRESSION_PULL_LAST_FULL_NAME),
      };
    },
    async writeLastRun(startedAt: string, full: boolean): Promise<void> {
      const names = [
        SUPPRESSION_PULL_LAST_RUN_NAME,
        ...(full ? [SUPPRESSION_PULL_LAST_FULL_NAME] : []),
      ];
      await db
        .insert(contactSyncCursor)
        .values(names.map((name) => ({ name, cursor: startedAt })))
        .onDuplicateKeyUpdate({ set: { cursor: startedAt } });
    },
    async countWritten(): Promise<number> {
      const [row] = await db
        .select({ rows: count() })
        .from(contactEvent)
        .where(pulledStops());
      return row?.rows ?? 0;
    },
    /** What the pull wrote, for the undo: all of it, or one run's. */
    async readPulled(run?: string) {
      const rows = await db
        .select({
          id: contactEvent.id,
          eventType: contactEvent.eventType,
          reference: contactEvent.providerReference,
          occurredAt: contactEvent.occurredAt,
        })
        .from(contactEvent)
        .where(pulledStops(run));
      return rows.map(({ reference, ...row }) => {
        const [run = "", ...source] = reference
          .slice(PULLED_STOP_REFERENCE_PREFIX.length)
          .split("/");
        return { ...row, run, source: source.join("/") };
      });
    },
    /**
     * Deletes pulled rows, no others. `keep` gets them whole first; if it
     * fails, they stay. The pull itself keeps none: drovr has the stop.
     */
    async removePulled(
      ids: readonly string[],
      keep?: (rows: (typeof contactEvent.$inferSelect)[]) => Promise<void>,
    ): Promise<number> {
      const mine = and(pulledStops(), inArray(contactEvent.id, [...ids]));
      return db.transaction(async (tx) => {
        const rows = await tx.select().from(contactEvent).where(mine);
        await keep?.(rows);
        await tx.delete(contactEvent).where(mine);
        return rows.length;
      });
    },
    async readContacts(
      contactIds: readonly string[],
    ): Promise<Map<string, PulledContact>> {
      if (contactIds.length === 0) return new Map();
      const ids = [...contactIds];
      const [contacts, identities, events] = await Promise.all([
        db
          .select({ id: contact.id })
          .from(contact)
          .where(inArray(contact.id, ids)),
        db
          .select({
            contactId: providerIdentity.contactId,
            id: min(providerIdentity.id),
          })
          .from(providerIdentity)
          .where(inArray(providerIdentity.contactId, ids))
          .groupBy(providerIdentity.contactId),
        db
          .select({
            id: contactEvent.id,
            contactId: contactEvent.contactId,
            eventType: contactEvent.eventType,
            reference: contactEvent.providerReference,
            occurredAt: contactEvent.occurredAt,
          })
          .from(contactEvent)
          .where(
            and(
              inArray(contactEvent.contactId, ids),
              inArray(contactEvent.eventType, [
                ...CONTACT_STOP_RULE_EVENT_TYPES,
              ]),
            ),
          ),
      ]);
      const known = new Map<string, PulledContact>(
        contacts.map(({ id }) => [id, { signals: [] }]),
      );
      for (const { contactId, id } of identities) {
        const entry = known.get(contactId);
        if (entry && id) entry.providerIdentityId = id;
      }
      for (const event of events) {
        const signal = stopSignalOfEvent(event);
        if (!signal) continue;
        const pulled = event.reference.startsWith(PULLED_STOP_REFERENCE_PREFIX);
        known
          .get(event.contactId)
          ?.signals.push(pulled ? { ...signal, pulledId: event.id } : signal);
      }
      return known;
    },
    /** Straight into the log: the usual writer would tell drovr. */
    async writeStops(stops: readonly PulledStop[], run: string): Promise<void> {
      await db
        .insert(contactEvent)
        .values(
          stops.map((stop) => {
            // With the reason: drovr keeps the date when it changes.
            const key = `drovr-suppression:${stop.contactId}:${stop.reason}:${stop.createdAt}`;
            return {
              contactId: stop.contactId,
              providerIdentityId: stop.providerIdentityId,
              provider: "ai-hero",
              providerEventId: key,
              providerReference:
                `${PULLED_STOP_REFERENCE_PREFIX}${run}/${stop.source ?? "unknown"}`.slice(
                  0,
                  500,
                ),
              eventType: EVENT_TYPE_OF_REASON[stop.reason],
              semanticIdempotencyKey: key,
              privacyLevel: "internal",
              identityEvidence: { source: "ai-hero", strength: "strong" },
              payloadSummary: {
                summary: "Account-wide stop read from drovr.",
                keywords: [
                  `contact-${stop.reason}`,
                  `source-${DROVR_SUPPRESSION_SOURCE_PREFIX}${stop.reason}`,
                ],
                restrictedPayloadStored: false,
              },
              schemaVersion: CONTACT_EVENT_SCHEMA_VERSION,
              occurredAt: new Date(stop.createdAt),
            };
          }),
        )
        // A retried step finds its own rows.
        .onDuplicateKeyUpdate({ set: { id: sql`${contactEvent.id}` } });
    },
  };
}
