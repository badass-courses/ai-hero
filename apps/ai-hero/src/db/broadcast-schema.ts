import {
	bigint,
	index,
	int,
	longtext,
	primaryKey,
	uniqueIndex,
	varbinary,
	varchar,
} from 'drizzle-orm/mysql-core'
import { mysqlTable } from './mysql-table'

const draft = () => varbinary('draft', { length: 768 }).notNull()
const sequence = () => int('seq', { unsigned: true }).notNull()
const millis = (name: string) =>
	bigint(name, { mode: 'number', unsigned: true })
export const broadcastDraft = mysqlTable(
	'BroadcastDraft',
	{
		id: varbinary('id', { length: 768 }).primaryKey(),
		revision: int('revision', { unsigned: true }).notNull().default(0),
		snapshot: longtext('snapshot'),
		summary: longtext('summary'),
		status: varchar('status', { length: 24 }),
		updatedAt: millis('updatedAt'),
	},
	(t) => ({
		recent: index('broadcastRecent').on(t.updatedAt, t.id),
		status: index('broadcastStatus').on(t.status, t.updatedAt, t.id),
	}),
)
export const broadcastEvent = mysqlTable(
	'BroadcastEvent',
	{
		draft: draft(),
		seq: sequence(),
		payload: longtext('payload').notNull(),
		version: int('version', { unsigned: true }),
		author: varchar('author', { length: 255 }),
		writtenAt: millis('writtenAt'),
		subject: longtext('subject'),
	},
	(t) => ({
		pk: primaryKey({ columns: [t.draft, t.seq] }),
		version: uniqueIndex('broadcastVersion').on(t.draft, t.version),
	}),
)
export const broadcastReceipt = mysqlTable(
	'BroadcastReceipt',
	{
		draft: draft(),
		commandId: varbinary('commandId', { length: 1024 }).notNull(),
		payload: longtext('payload').notNull(),
		intent: varchar('intent', { length: 64 }),
		response: longtext('response'),
	},
	(t) => ({ pk: primaryKey({ columns: [t.draft, t.commandId] }) }),
)
export const broadcastNotice = mysqlTable(
	'BroadcastNotice',
	{ draft: draft(), seq: sequence() },
	(t) => ({ pk: primaryKey({ columns: [t.draft, t.seq] }) }),
)
