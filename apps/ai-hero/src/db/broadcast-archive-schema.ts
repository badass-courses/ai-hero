import {
  bigint,
  index,
  json,
  longtext,
  mysqlEnum,
  varchar,
} from "drizzle-orm/mysql-core";
import type { BroadcastResults } from "../lib/broadcasts/schema";
import { mysqlTable } from "./mysql-table";

// The migration sets utf8mb4_0900_bin on the table, including cursor comparisons.
export const broadcastArchive = mysqlTable(
  "BroadcastArchive",
  {
    id: varchar("id", { length: 255 }).primaryKey(),
    origin: mysqlEnum("origin", ["kit", "drovr"]).notNull(),
    providerId: varchar("providerId", { length: 255 }).notNull(),
    subject: longtext("subject").notNull(),
    preview: longtext("preview").notNull(),
    body: longtext("body").notNull(),
    sender: json("sender").$type<{ name: string; address: string }>().notNull(),
    sentAt: bigint("sentAt", { mode: "number" }).notNull(),
    results: json("results").$type<BroadcastResults>().notNull(),
    importId: varchar("importId", { length: 64 }).notNull(),
  },
  (t) => ({ timeline: index("archiveTimeline").on(t.sentAt, t.id) }),
);
