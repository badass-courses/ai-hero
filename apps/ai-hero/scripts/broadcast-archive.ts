// From apps/ai-hero: pnpm exec tsx scripts/broadcast-archive.ts check|apply|undo /absolute/messages.ndjson.gz /absolute/totals.ndjson <asOf-ISO-UTC>
// Reuse identical inputs for undo. Only apply/undo need DATABASE_URL.
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { loadKit } from "../src/lib/broadcasts/kit-import";
import {
  changeArchive,
  NoMatchingImport,
} from "../src/lib/broadcasts/archive-write";

function lines(path: string, gzip = false) {
  const file = realpathSync(path);
  if (
    !isAbsolute(path) ||
    file.startsWith(resolve(import.meta.dirname, "../../..") + "/")
  )
    throw Error("Use external files");
  const bytes = readFileSync(file);
  return (gzip ? gunzipSync(bytes) : bytes)
    .toString("utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line) as unknown);
}
async function main() {
  const [mode, messages, reports, asOf, ...extra] = process.argv.slice(2);
  if (
    !messages ||
    !reports ||
    !asOf ||
    extra.length ||
    (mode !== "check" && mode !== "apply" && mode !== "undo")
  )
    throw Error("Arguments");
  const { rows, mismatches } = loadKit(
    lines(messages, true),
    lines(reports),
    asOf,
  );
  console.log(
    JSON.stringify({
      selected: rows.length,
      matched: rows.length - mismatches.length,
      mismatches: mismatches.length,
    }),
  );
  if (mismatches.length) {
    console.error(JSON.stringify({ ids: mismatches }));
    process.exitCode = 1;
    return;
  }
  if (mode === "check") return;
  if (!process.env.DATABASE_URL) throw Error("Database required");
  const connection = await mysql.createConnection(process.env.DATABASE_URL);
  try {
    console.log(
      JSON.stringify({
        changed: await changeArchive(drizzle(connection), mode, rows),
      }),
    );
  } finally {
    await connection.end();
  }
}
// Never expose input lines, addresses or SQL parameters in errors.
main().catch((error: unknown) => {
  console.error(
    error instanceof NoMatchingImport
      ? error.message
      : "Archive failed. Check arguments, export format and database settings.",
  );
  process.exitCode = 1;
});
