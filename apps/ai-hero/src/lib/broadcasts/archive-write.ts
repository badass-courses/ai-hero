import { isDeepStrictEqual } from "node:util";
import { and, count, eq, inArray } from "drizzle-orm";
import type { MySql2Database } from "drizzle-orm/mysql2";
import { broadcastArchive as table } from "../../db/broadcast-archive-schema";
import type { ArchiveRow } from "./kit-import";

export class NoMatchingImport extends Error {
  constructor() {
    super(
      "Nothing removed. Other rows from this provider exist. Use the exact files and snapshot timestamp from apply.",
    );
  }
}

export function changeArchive(
  db: MySql2Database,
  mode: "apply" | "undo",
  rows: ArchiveRow[],
) {
  const batch = rows[0];
  if (
    !batch ||
    rows.some(
      (row) => row.origin !== batch.origin || row.importId !== batch.importId,
    )
  )
    throw Error("Expected one archive import");
  const ids = rows.map((row) => row.id);
  return db.transaction(async (tx) => {
    // Keep round trips independent of batch size inside the short Vitess transaction.
    const existing = await tx
      .select()
      .from(table)
      .where(inArray(table.id, ids))
      .for("update");
    const byId = new Map(existing.map((row) => [row.id, row]));
    const pending = rows.filter((row) => {
      const saved = byId.get(row.id);
      if (!saved) return mode === "apply";
      if (mode === "undo" && saved.importId !== batch.importId) return false;
      if (!isDeepStrictEqual({ ...saved, importId: batch.importId }, row))
        throw Error("Archive conflict");
      return mode === "undo";
    });
    if (mode === "apply") {
      if (pending.length) await tx.insert(table).values(pending);
    } else if (pending.length) {
      await tx
        .delete(table)
        .where(and(inArray(table.id, ids), eq(table.importId, batch.importId)));
    } else {
      const [result] = await tx
        .select({ total: count() })
        .from(table)
        .where(eq(table.origin, batch.origin));
      if (result?.total) throw new NoMatchingImport();
    }
    return pending.length;
  });
}
