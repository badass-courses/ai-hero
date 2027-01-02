import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/mysql2";
import { createConnection } from "mysql2/promise";
import { expect, it, vi } from "vitest";
import { readArchive } from "./archive";
import { changeArchive, NoMatchingImport } from "./archive-write";
import type { ArchiveRow } from "./kit-import";

vi.mock("../../db/client", () => ({ db: {} }));
const uri = process.env.DATABASE_TEST_MYSQL_URL;
it.skipIf(!uri)(
  "keeps immutable archive rows and undoes only this import",
  async () => {
    if (!uri || new URL(uri).pathname !== "/broadcast_test")
      throw Error("Use disposable broadcast_test");
    const connection = await createConnection(uri);
    try {
      await connection.query(
        readFileSync(
          new URL(
            "../../db/migrations/20270102_ai_hero_broadcast_archive.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      );
      const writes: string[] = [];
      const db = drizzle(connection, {
        logger: {
          logQuery(query) {
            if (/^(insert|delete)/i.test(query)) writes.push(query);
          },
        },
      });
      const store = readArchive(db);
      const row: ArchiveRow = {
        id: "kit-A",
        providerId: "A",
        origin: "kit",
        sentAt: 0,
        sender: { name: "Test", address: "invalid" },
        subject: "A",
        preview: "",
        body: "a".repeat(70000),
        results: {
          asOf: new Date(0).toISOString(),
          openedPeople: null,
          clickedPeople: null,
          unsubscribedPeople: null,
          sent: 1,
          links: null,
          delivered: null,
        },
        importId: "first",
      };
      const second = {
        ...row,
        id: "kit-a",
        providerId: "a",
        importId: "second",
      };
      const third = { ...second, id: "kit-b", providerId: "b", sentAt: -1 };
      const batch = [{ ...row, importId: "second" }, second, third];
      expect(await changeArchive(db, "apply", [row])).toBe(1);
      expect(await store.get(second.id)).toBeNull();
      await expect(
        changeArchive(db, "apply", [
          second,
          { ...row, subject: "B", importId: "second" },
        ]),
      ).rejects.toThrow("conflict");
      expect(await store.get(second.id)).toBeNull();
      writes.length = 0;
      expect(await changeArchive(db, "apply", batch)).toBe(2);
      expect(writes).toHaveLength(1);
      expect(await changeArchive(db, "apply", batch)).toBe(0);
      const [first] = await store.list({ limit: 1 });
      expect(first).toMatchObject({
        id: second.id,
        status: "sent",
        readOnly: true,
        origin: "kit",
      });
      expect((await store.list({ limit: 1, before: first }))[0]?.id).toBe(
        row.id,
      );
      expect(await store.list({ limit: 2, status: "editing" })).toEqual([]);
      expect(await store.list({ limit: 2, origin: "drovr" })).toEqual([]);
      expect(await store.results(row.id)).toEqual(row.results);
      expect((await store.version(row.id, 1))?.body).toBe(row.body);
      expect(await store.version(row.id, 2)).toBeNull();
      expect(await store.versions(row.id)).toHaveLength(1);
      await expect(
        changeArchive(
          db,
          "undo",
          batch.map((r) => ({ ...r, importId: "wrong" })),
        ),
      ).rejects.toBeInstanceOf(NoMatchingImport);
      writes.length = 0;
      expect(await changeArchive(db, "undo", batch)).toBe(2);
      expect(writes).toHaveLength(1);
      await expect(changeArchive(db, "undo", batch)).rejects.toBeInstanceOf(
        NoMatchingImport,
      );
      expect(await store.get(second.id)).toBeNull();
      expect(await store.get(row.id)).not.toBeNull();
      expect(await changeArchive(db, "undo", [row])).toBe(1);
      expect(await changeArchive(db, "undo", [row])).toBe(0);
    } finally {
      await connection.end();
    }
  },
);
