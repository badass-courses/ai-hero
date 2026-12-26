/**
 * Takes stops the drovr pull wrote out of our records again: one run, one of
 * drovr's sources (an import), one reason, or a mix. Counts only, unless
 * `--write`.
 *
 *   pnpm drovr-stops:undo                                  # every group there is
 *   pnpm drovr-stops:undo --run <run> --source <source>    # what would go
 *   pnpm drovr-stops:undo --run <run> --write --keep <new private file>
 *
 * Only rows the pull wrote can go; a stop from our own pages or from Kit
 * stays. The rows are saved to the file, whole, before they are deleted.
 *
 * drovr decides who it mails, and the pull writes a stop again for as long as
 * drovr holds it. So lift a wrong import at drovr first, or switch the pull
 * off (AIH_DROVR_SUPPRESSION_PULL_ENABLED).
 */
import { appendFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { closeDatabasePool, db } from "../db/client";
import { createDrizzleSuppressionPullStore } from "../lib/subscriber-marketing/drovr-suppression-pull-live";

const BATCH = 500;

async function main() {
  const { values } = parseArgs({
    options: {
      run: { type: "string" },
      source: { type: "string" },
      reason: { type: "string" },
      write: { type: "boolean", default: false },
      keep: { type: "string" },
    },
  });
  const store = createDrizzleSuppressionPullStore(db);
  const chosen = (await store.readPulled(values.run)).filter(
    (row) =>
      (!values.source || row.source === values.source) &&
      (!values.reason || row.eventType === `contact.${values.reason}`),
  );
  const groups = new Map<string, number>();
  for (const row of chosen) {
    const group = [row.run, row.source, row.eventType].join(" | ");
    groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  for (const [group, rows] of [...groups].sort()) console.log(rows, group);
  console.log(`${chosen.length} rows`);

  if (!values.write) return;
  if (!values.run && !values.source)
    throw new Error("--write needs --run or --source");
  if (!values.keep) throw new Error("--write needs --keep <new file>");
  // `wx`: never over an earlier file.
  await writeFile(values.keep, "", { flag: "wx", mode: 0o600 });
  let removed = 0;
  for (let at = 0; at < chosen.length; at += BATCH) {
    const rows = await store.removePulled(
      chosen.slice(at, at + BATCH).map((row) => row.id),
      (rows) =>
        appendFile(
          values.keep!,
          rows.map((row) => `${JSON.stringify(row)}\n`).join(""),
        ),
    );
    removed += rows;
  }
  console.log(`${removed} rows deleted, kept in ${values.keep}`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(closeDatabasePool);
