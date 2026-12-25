import { afterEach, describe, expect, it, vi } from 'vitest'

import {
	dropQueryValues,
	dropQueryValuesFromText,
	summarizeDatabaseError,
} from './drop-query-values'
import { log } from './logger'
import { redactedErrorMessage, serializeError } from './logger-utils'

const VALUE = "o'reader@example.test"

/** The shape mysql2 3.22 rejects with. Messages below are copied from MySQL 8.4. */
function mysqlError(
	message: string,
	fields: { code: string; errno: number; sqlState: string; sql?: string },
) {
	return Object.assign(new Error(message), {
		sql: `insert into \`AI_User\` (\`id\`, \`email\`) values ('u1', '${VALUE}')`,
		...fields,
		sqlMessage: message,
	})
}

const duplicate = () =>
	mysqlError(`Duplicate entry '${VALUE}' for key 'AI_User.email'`, {
		code: 'ER_DUP_ENTRY',
		errno: 1062,
		sqlState: '23000',
	})

afterEach(() => {
	vi.restoreAllMocks()
})

describe('summarizeDatabaseError', () => {
	it('keeps the code, the table and the shape of the message', () => {
		expect(summarizeDatabaseError(duplicate())).toEqual({
			name: 'Error',
			message: "Duplicate entry '[value]' for key 'AI_User.email'",
			code: 'ER_DUP_ENTRY',
			errno: 1062,
			sqlState: '23000',
			table: 'AI_User',
		})
	})

	it.each([
		['select `id` from `AI_Purchase` where `id` = 1', 'AI_Purchase'],
		['select * from (select * from `AI_Post` where 1) `p`', 'AI_Post'],
		['update `AI_Coupon` set `code` = 1', 'AI_Coupon'],
		['delete from `AI_Session` where 1', 'AI_Session'],
		['insert ignore into AI_Tag (id) values (1)', 'AI_Tag'],
		['select 1', undefined],
	])('names the table in %s', (sql, table) => {
		const error = mysqlError('Lost connection', {
			code: 'PROTOCOL_CONNECTION_LOST',
			errno: 2013,
			sqlState: 'HY000',
			sql,
		})
		expect(summarizeDatabaseError(error)?.table).toBe(table)
	})

	it('reads through an error that wraps the database error', () => {
		const wrapped = new Error('Could not save the profile', {
			cause: duplicate(),
		})
		expect(summarizeDatabaseError(wrapped)).toMatchObject({
			message: 'Could not save the profile',
			cause: { code: 'ER_DUP_ENTRY', table: 'AI_User' },
		})
	})

	it('drops the parameters newer Drizzle puts in its own error', () => {
		const error = Object.assign(
			new Error(
				`Failed query: insert into \`AI_User\` values (?, ?)\nparams: u1,${VALUE}`,
			),
			{
				query: 'insert into `AI_User` values (?, ?)',
				params: ['u1', VALUE],
				cause: duplicate(),
			},
		)
		const summary = summarizeDatabaseError(error)
		expect(summary?.table).toBe('AI_User')
		expect(summary?.message).toContain('Failed query: insert into `AI_User`')
		expect(JSON.stringify(summary)).not.toContain('reader')
	})

	it('leaves everything else alone', () => {
		expect(summarizeDatabaseError(new Error('nope'))).toBeNull()
		expect(summarizeDatabaseError('nope')).toBeNull()
		expect(summarizeDatabaseError({ query: 'agents', params: [] })).toBeNull()
	})
})

describe('dropQueryValuesFromText', () => {
	it.each([
		[
			`Incorrect integer value: '${VALUE}' for column 'n' at row 1`,
			"Incorrect integer value: '[value]' for column 'n' at row 1",
		],
		[
			`Incorrect string value: '${VALUE}' for function uuid_to_bin`,
			"Incorrect string value: '[value]' for function uuid_to_bin",
		],
		[
			`Truncated incorrect DOUBLE value: '${VALUE}'`,
			"Truncated incorrect DOUBLE value: '[value]'",
		],
		[
			`BIGINT UNSIGNED value is out of range in '${VALUE}'`,
			"BIGINT UNSIGNED value is out of range in '[value]'",
		],
		[
			`the right syntax to use near '${VALUE}' at line 1`,
			"the right syntax to use near '[value]' at line 1",
		],
		[
			`target: x.-.primary: Duplicate entry '${VALUE}' for key 'AI_User.email' (errno 1062) (CallerID: x): Sql: "insert into AI_User", BindVars: {v1: "${VALUE}"}`,
			"target: x.-.primary: Duplicate entry '[value]' for key 'AI_User.email' (errno 1062) (CallerID: x): Sql: [removed]",
		],
	])('takes the value out of %s', (text, expected) => {
		expect(dropQueryValuesFromText(text)).toBe(expected)
	})

	it.each([
		"Unknown column 'nope' in 'field list'",
		"Table 'ai_hero.AI_Missing' doesn't exist",
		"Data too long for column 'id' at row 1",
		'Incorrect value',
		'Lesson not found',
	])('keeps %s as it is', (text) => {
		expect(dropQueryValuesFromText(text)).toBe(text)
	})

	it('cuts long text at its first value', () => {
		const long = 'x'.repeat(200_000)
		expect(
			dropQueryValuesFromText(`Duplicate entry '${long}' for key 'k'`),
		).toBe('[200030 characters removed]')
		expect(
			dropQueryValuesFromText(`Failed query: select 1\nparams: ${long}`),
		).toBe('Failed query: select 1[200009 characters removed]')
		expect(dropQueryValuesFromText(long)).toBe(long)
	})

	it.each([
		['Sql: "', '\n '],
		['Failed query: x\nparams:', '\n   '],
		['', "Duplicate entry '"],
		['', 'Incorrect '],
		['', 'Invalid JSON text '],
		['', "syntax to use near '"],
	])('is quick on %j and then %j, over and over', (start, part) => {
		for (const length of [9_000, 200_000]) {
			const text = start + part.repeat(length / part.length)
			const started = performance.now()
			dropQueryValuesFromText(text)
			expect(performance.now() - started).toBeLessThan(500)
		}
	})

	it('keeps the stack frames after the message', () => {
		const stack = `Error: Failed query: select 1\nparams: ${VALUE}\n    at run (a.ts:1:1)`
		expect(dropQueryValuesFromText(stack)).toBe(
			'Error: Failed query: select 1\nparams: [removed]\n    at run (a.ts:1:1)',
		)
	})
})

describe('dropQueryValues', () => {
	it('returns other values untouched', () => {
		const error = new Error('nope')
		const date = new Date(0)
		expect(dropQueryValues(error)).toBe(error)
		expect(dropQueryValues(date)).toBe(date)
		expect(dropQueryValues({ a: [1, null, undefined, 'x'] })).toEqual({
			a: [1, null, undefined, 'x'],
		})
	})

	it('keeps the other fields of an object that describes a failed query', () => {
		const { message, sql, code } = duplicate()
		expect(
			dropQueryValues({ message, sql, code, status: 409, route: '/a' }),
		).toEqual({
			message: "Duplicate entry '[value]' for key 'AI_User.email'",
			code: 'ER_DUP_ENTRY',
			table: 'AI_User',
			status: 409,
			route: '/a',
		})
	})

	it('stops on an object that holds itself', () => {
		const loop: { self?: unknown } = {}
		loop.self = loop
		let copy = dropQueryValues(loop) as typeof loop
		for (let i = 0; i < 8 && copy !== loop; i++) copy = copy.self as typeof loop
		expect(copy).toBe(loop)
	})
})

describe('what reaches the log', () => {
	const written = () => {
		const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
		return () => JSON.parse(String(spy.mock.calls[0]?.[0]))
	}

	it('a raw database error, however it is nested', async () => {
		const line = written()
		await log.error('solution.update.error', {
			error: duplicate(),
			solutionId: 's1',
			attempts: [{ error: duplicate() }],
		})
		expect(line()).toMatchObject({
			level: 'error',
			event: 'solution.update.error',
			solutionId: 's1',
			error: { code: 'ER_DUP_ENTRY', errno: 1062, table: 'AI_User' },
			attempts: [{ error: { code: 'ER_DUP_ENTRY' } }],
		})
		expect(JSON.stringify(line())).not.toContain('reader')
	})

	it('a message and stack passed as text', async () => {
		const line = written()
		const error = duplicate()
		await log.error('api.lessons.solution.put.failed', {
			error: error.message,
			stack: error.stack,
		})
		expect(line().error).toBe(
			"Duplicate entry '[value]' for key 'AI_User.email'",
		)
		expect(line().stack).toContain('drop-query-values.test')
		expect(JSON.stringify(line())).not.toContain('reader')
	})

	it('a line even when a field throws', async () => {
		const line = written()
		const error = Object.defineProperty(new Error('x'), 'cause', {
			get() {
				throw new Error('no')
			},
		})
		const nested = {
			get boom() {
				throw new Error('no')
			},
		}
		await log.error('odd', { id: 1, nested, error })
		expect(line()).toMatchObject({
			event: 'odd',
			id: 1,
			nested: '[unreadable]',
			error: '[unreadable]',
		})
	})

	it('a line even when no field can be read', async () => {
		const line = written()
		await log.error('odd', {
			get boom() {
				throw new Error('no')
			},
		})
		expect(line()).toMatchObject({ event: 'odd', data: '[unreadable]' })
	})

	it('a thrown object that is not an error', () => {
		expect(serializeError({ message: duplicate().message }).message).toBe(
			"Duplicate entry '[value]' for key 'AI_User.email'",
		)
	})

	it('a serialized error, with its table', () => {
		const serialized = serializeError(duplicate())
		expect(serialized).toMatchObject({
			code: 'ER_DUP_ENTRY',
			table: 'AI_User',
		})
		expect(JSON.stringify(serialized)).not.toContain('reader')
		expect(redactedErrorMessage(duplicate())).not.toContain('reader')
	})
})
