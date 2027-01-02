import { and, desc, eq, lt, or } from "drizzle-orm";
import { broadcastArchive as table } from "../../db/broadcast-archive-schema";
import { db } from "../../db/client";
import type { BroadcastStore } from "./reader";
import {
  broadcastResults,
  broadcastSummary,
  type BroadcastSummary,
} from "./schema";

const fields = {
  id: table.id,
  origin: table.origin,
  subject: table.subject,
  preview: table.preview,
  sender: table.sender,
  sentAt: table.sentAt,
};
function summary(row: Pick<typeof table.$inferSelect, keyof typeof fields>) {
  const sent = new Date(row.sentAt).toISOString();
  return broadcastSummary.parse({
    id: row.id,
    origin: row.origin,
    subject: row.subject,
    preview: row.preview,
    sender: row.sender,
    kind: "broadcast",
    status: "sent",
    version: 1,
    label: "",
    readOnly: true,
    scheduledFor: null,
    createdAt: sent,
    updatedAt: sent,
    updatedBy: row.origin,
    audience: null,
    delivery: null,
    links: {
      admin: `https://www.aihero.dev/admin/broadcasts/${encodeURIComponent(row.id)}`,
    },
  });
}
function versionInfo(mail: BroadcastSummary) {
  return {
    version: 1,
    subject: mail.subject,
    createdAt: mail.createdAt,
    createdBy: mail.updatedBy,
  };
}

export function readArchive(
  database: Pick<typeof db, "select">,
): BroadcastStore {
  async function get(id: string) {
    const [row] = await database
      .select({ ...fields, body: table.body })
      .from(table)
      .where(eq(table.id, id));
    return row ? { ...summary(row), body: row.body, reasons: [] } : null;
  }
  return {
    get,
    async list({ origin, status, before, limit }) {
      if (origin === "site" || (status && status !== "sent")) return [];
      const time = before && Date.parse(before.updatedAt);
      const rows = await database
        .select(fields)
        .from(table)
        .where(
          and(
            origin && eq(table.origin, origin),
            before && time !== undefined
              ? or(
                  lt(table.sentAt, time),
                  and(eq(table.sentAt, time), lt(table.id, before.id)),
                )
              : undefined,
          ),
        )
        .orderBy(desc(table.sentAt), desc(table.id))
        .limit(limit);
      return rows.map(summary);
    },
    async versions(id) {
      const mail = await get(id);
      return mail ? [versionInfo(mail)] : null;
    },
    async version(id, version) {
      if (version !== 1) return null;
      const mail = await get(id);
      return mail
        ? {
            ...versionInfo(mail),
            preview: mail.preview,
            body: mail.body,
            label: mail.label,
          }
        : null;
    },
    async results(id) {
      const [row] = await database
        .select({ results: table.results })
        .from(table)
        .where(eq(table.id, id));
      return row ? broadcastResults.parse(row.results) : null;
    },
  };
}
export const archiveStore = readArchive(db);
