/**
 * Keeps a failed database query's values out of the logs.
 *
 * mysql2 puts the whole statement on the error, values included, as `sql`, and
 * MySQL repeats the rejected value in the message. The log needs to say what
 * went wrong and where: the error code, the table and the shape of the message.
 *
 * `log` runs everything it writes through `dropQueryValues`. Code that writes an
 * error with `console` instead has to call it.
 */

type ErrorLike = Record<string, unknown>

export type DatabaseErrorSummary = {
	name?: string
	message: string
	code?: string | number
	errno?: number
	sqlState?: string
	table?: string
	cause?: DatabaseErrorSummary
}

const VALUE = '[value]'
const UNREADABLE = '[unreadable]'
const MAX_DEPTH = 6

// Text that MySQL, Vitess and Drizzle put values in. A value can hold a quote,
// so each pattern runs to the words that follow the value, not to the next quote.
// A stack repeats the message, so the open-ended ones stop at its first frame.
const MESSAGE_VALUES: Array<[RegExp, string]> = [
	[/\bSql: "[\s\S]*?(?=\n\s+at |$)/g, 'Sql: [removed]'],
	[/\bBindVars: \{[\s\S]*?(?=\n\s+at |$)/g, 'BindVars: [removed]'],
	[
		/(\bFailed query: [\s\S]*?\nparams:)[\s\S]*?(?=\n\s+at |$)/g,
		'$1 [removed]',
	],
	[
		/\bDuplicate entry '[\s\S]*?' for key (?=['`"\w])/g,
		`Duplicate entry '${VALUE}' for key `,
	],
	[
		/\b((?:Incorrect|Truncated incorrect|Invalid default) [\w ()]{0,40}?value): '[\s\S]*?'(?= for (?:column|function)|\n|$)/gi,
		`$1: '${VALUE}'`,
	],
	[
		/(\bInvalid JSON text[\s\S]*?) value for column/g,
		'Invalid JSON text in value for column',
	],
	[
		/(\bsyntax (?:to use|error at position \d+) near) '[\s\S]*?'(?= at line| \(|\n|$)/g,
		`$1 '${VALUE}'`,
	],
	[/(\bvalue is out of range in) '[\s\S]*?'(?=\n|$)/g, `$1 '${VALUE}'`],
]

// The patterns above get slow on long text, so there the first value ends it.
const LONG_TEXT = 10_000
const FIRST_VALUE =
	/\b(?:Sql: "|BindVars: \{|Duplicate entry '|Invalid JSON text|syntax (?:to use|error at position \d+) near '|value is out of range in '|(?:Incorrect|Truncated incorrect|Invalid default) [\w ()]{0,40}?value: ')|\nparams:/i

/** Error text with the query values taken out. Other text comes back as it was. */
export function dropQueryValuesFromText(text: string): string {
	if (text.length > LONG_TEXT) {
		const start = text.search(FIRST_VALUE)
		if (start < 0) return text
		return `${text.slice(0, start)}[${text.length - start} characters removed]`
	}
	return MESSAGE_VALUES.reduce(
		(current, [pattern, replacement]) => current.replace(pattern, replacement),
		text,
	)
}

function isObject(value: unknown): value is ErrorLike {
	return typeof value === 'object' && value !== null
}

/** mysql2 sets `sql` and `sqlMessage`; newer Drizzle wraps that with `query` and `params`. */
function holdsQuery(value: ErrorLike): boolean {
	if (!(value instanceof Error) && typeof value.message !== 'string') {
		return false
	}
	return (
		typeof value.sqlMessage === 'string' ||
		(typeof value.sql === 'string' && 'code' in value) ||
		(typeof value.query === 'string' && Array.isArray(value.params))
	)
}

function isDatabaseError(value: unknown, depth = 0): value is ErrorLike {
	if (!isObject(value) || depth > MAX_DEPTH) return false
	return (
		holdsQuery(value) ||
		(value instanceof Error && isDatabaseError(value.cause, depth + 1))
	)
}

// Writes name their table first. A read is matched on Drizzle's backquotes.
const TABLE_PATTERNS = [
	/^\s*(?:insert\s+(?:ignore\s+)?into|replace\s+into|update|delete\s+from)\s+`?([\w$.-]+)/i,
	/\bfrom\s+`([\w$.-]+)`/i,
]

function tableOf(statement: unknown): string | undefined {
	if (typeof statement !== 'string') return undefined
	for (const pattern of TABLE_PATTERNS) {
		const table = statement.match(pattern)?.[1]
		if (table) return table
	}
	return undefined
}

function summarize(error: ErrorLike, depth = 0): DatabaseErrorSummary {
	const { name, message, sqlMessage, code, errno, sqlState, cause } = error
	const table = tableOf(error.sql) ?? tableOf(error.query)
	const text = typeof message === 'string' && message ? message : sqlMessage

	return {
		...(typeof name === 'string' && { name }),
		message: dropQueryValuesFromText(typeof text === 'string' ? text : ''),
		...((typeof code === 'string' || typeof code === 'number') && { code }),
		...(typeof errno === 'number' && { errno }),
		...(typeof sqlState === 'string' && { sqlState }),
		...(table && { table }),
		...(depth < MAX_DEPTH &&
			isObject(cause) && { cause: summarize(cause, depth + 1) }),
	}
}

/** The loggable part of a database error, or `null` when it isn't one. */
export function summarizeDatabaseError(
	error: unknown,
): DatabaseErrorSummary | null {
	return isDatabaseError(error) ? summarize(error) : null
}

// What a plain object that describes a failed query loses.
const QUERY_FIELDS = new Set(['sql', 'sqlMessage', 'query', 'params'])

function isPlainObject(value: ErrorLike): boolean {
	const prototype = Object.getPrototypeOf(value)
	return prototype === Object.prototype || prototype === null
}

/**
 * A copy of `value` that is safe to log: database errors become their summary
 * and error text loses its query values, however deep they sit. Everything else,
 * including any other kind of error, is returned untouched. It never throws: a
 * part that can't be read becomes a note, so that the rest still gets logged.
 */
export function dropQueryValues(value: unknown, depth = 0): unknown {
	try {
		return safeCopy(value, depth)
	} catch {
		return UNREADABLE
	}
}

function safeCopy(value: unknown, depth: number): unknown {
	if (typeof value === 'string') return dropQueryValuesFromText(value)
	if (!isObject(value) || depth > MAX_DEPTH) return value

	const summary = summarizeDatabaseError(value)
	if (summary && !isPlainObject(value)) return summary

	if (Array.isArray(value)) {
		return value.map((item) => dropQueryValues(item, depth + 1))
	}
	if (!isPlainObject(value)) return value
	const copy = Object.fromEntries(
		Object.entries(value)
			.filter(([key]) => !summary || !QUERY_FIELDS.has(key))
			.map(([key, item]) => [key, dropQueryValues(item, depth + 1)]),
	)
	return { ...copy, ...summary }
}
