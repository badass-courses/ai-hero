import { createHash } from 'node:crypto'
import type { NextRequest } from 'next/server'
import { getUserAbilityForRequest } from '@/server/ability-for-request'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'
import { Ratelimit } from '@upstash/ratelimit'
import { z } from 'zod'
import { BroadcastError } from './drafts'
import {
	broadcastCopy,
	broadcastText,
	broadcastEdit,
	broadcastQuery,
	broadcastDiscard,
	idempotencyKey,
	revision,
} from './schema'
import { broadcasts } from './service'

const limiter = new Ratelimit({
	redis,
	prefix: 'broadcast:token',
	limiter: Ratelimit.slidingWindow(120, '1 m'),
	timeout: 1000,
})
async function authenticate(request: NextRequest, write: boolean) {
	const header = request.headers.get('authorization')
	const unauthorized = new BroadcastError(
		401,
		'unauthorized',
		'Sign in or use a valid personal access token.',
	)
	const scope = write ? 'email:write' : 'email:read'
	if (header !== null) {
		const match = /^Bearer\s+(\S+)$/i.exec(header)
		if (!match) throw unauthorized
		const auth = await getUserAbilityForRequest(request)
		if (!auth.user) throw unauthorized
		if (
			auth.authMethod !== 'personal-access-token' ||
			!auth.verifiedPatScopes?.includes(scope)
		)
			throw new BroadcastError(
				403,
				'forbidden',
				`Use a personal access token with ${scope}.`,
			)
		const principal = createHash('sha256').update(match[1]!).digest('hex')
		const verdict = await limiter.limit(principal).catch(() => null)
		if (verdict && !verdict.success && verdict.reason !== 'timeout')
			return failure(
				429,
				'rate-limit',
				'Try again in a minute.',
				{},
				{
					'Retry-After': String(
						Math.max(1, Math.ceil((verdict.reset - Date.now()) / 1000)),
					),
				},
			)
		return {
			author: auth.user.id,
			principal,
			canRead: auth.verifiedPatScopes.includes('email:read'),
		}
	}
	const { session, ability } = await getServerAuthSession()
	if (!session?.user?.id) throw unauthorized
	if (!ability.can('manage', 'all'))
		throw new BroadcastError(403, 'forbidden', 'Admin access required.')
	if (write && request.headers.get('origin') !== request.nextUrl.origin)
		throw new BroadcastError(
			403,
			'forbidden',
			'Use the admin site for session writes.',
		)
	return {
		author: session.user.id,
		principal: `session:${session.user.id}`,
		canRead: true,
	}
}
function failure(
	status: number,
	code: string,
	error: string,
	extra: object = {},
	headers: Record<string, string> = {},
) {
	return Response.json(
		{ error, code, docs: '/api', ...extra },
		{ status, headers: { 'Cache-Control': 'private, no-store', ...headers } },
	)
}
const empty = z.strictObject({})
const transientErrnos = new Set([1105, 1317, 2002, 2003, 2006, 2013])
const transient = new Set([
	'ER_LOCK_DEADLOCK',
	'ER_LOCK_WAIT_TIMEOUT',
	'ER_CON_COUNT_ERROR',
	'ER_TOO_MANY_USER_CONNECTIONS',
	'ER_SERVER_SHUTDOWN',
	'PROTOCOL_CONNECTION_LOST',
	'PROTOCOL_SEQUENCE_TIMEOUT',
	'ECONNREFUSED',
	'ECONNRESET',
	'ETIMEDOUT',
	'EPIPE',
	'EAI_AGAIN',
	'ENETUNREACH',
	'EHOSTUNREACH',
])
class InputError extends Error {
	constructor(readonly issues: z.core.$ZodIssue[]) {
		super()
	}
}
function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
	const result = schema.safeParse(value)
	if (!result.success) throw new InputError(result.error.issues)
	return result.data
}
async function json(request: NextRequest, optional = false) {
	try {
		const text = await request.text()
		return optional && !text ? {} : (JSON.parse(text) as unknown)
	} catch {
		throw new BroadcastError(400, 'invalid-json', 'Send a JSON object.')
	}
}
export type Operation =
	| 'list'
	| 'create'
	| 'get'
	| 'edit'
	| 'discard'
	| 'restore'
	| 'versions'
	| 'version'
	| 'results'
export function handler(operation: Operation) {
	return async (
		request: NextRequest,
		context: { params: Promise<{ id?: string; version?: string }> },
	) => {
		try {
			const write = ['create', 'edit', 'discard', 'restore'].includes(operation)
			const caller = await authenticate(request, write)
			if (caller instanceof Response) return caller
			const params = request.nextUrl.searchParams
			const query = Object.fromEntries(params)
			if (operation !== 'list' && operation !== 'discard') parse(empty, query)
			const id = (await context.params)?.id ?? ''
			const key = write
				? parse(
						idempotencyKey.optional(),
						request.headers.get('Idempotency-Key') ?? undefined,
					)
				: undefined
			const ok = (value: unknown, status = 200) => {
				if (value === null)
					throw new BroadcastError(
						404,
						'not-found',
						'Broadcast or version not found.',
					)
				return Response.json(value, {
					status,
					headers: { 'Cache-Control': 'private, no-store' },
				})
			}
			switch (operation) {
				case 'list':
					return ok(await broadcasts.list(parse(broadcastQuery, query)))
				case 'get':
					return ok(await broadcasts.get(id))
				case 'results':
					return ok(await broadcasts.results(id))
				case 'version':
					return ok(
						await broadcasts.version(
							id,
							parse(revision, (await context.params).version),
						),
					)
				case 'versions': {
					const versions = await broadcasts.versions(id)
					return ok(versions ? { versions } : null)
				}
				case 'create': {
					const data = await json(request)
					const input =
						data && typeof data === 'object' && 'from' in data
							? parse(broadcastCopy, data)
							: parse(broadcastText, data)
					if ('from' in input && !caller.canRead)
						throw new BroadcastError(
							403,
							'forbidden',
							'Copying requires email:read and email:write.',
						)
					return ok(
						await broadcasts.mutate(caller, { op: 'create', input }, key),
						201,
					)
				}
				default: {
					const header = request.headers.get('X-AIH-Expected-Revision')
					if (header === null)
						throw new BroadcastError(
							428,
							'revision-required',
							'Set X-AIH-Expected-Revision to the version you loaded.',
						)
					const version = parse(revision, header)
					if (operation === 'edit')
						return ok(
							await broadcasts.mutate(
								caller,
								{
									op: 'edit',
									id,
									version,
									input: parse(broadcastEdit, await json(request)),
								},
								key,
							),
						)
					parse(empty, await json(request, true))
					if (operation === 'discard')
						return ok(
							await broadcasts.mutate(
								caller,
								{
									op: 'discard',
									id,
									version,
									endsApproval:
										parse(broadcastDiscard, query).endsApproval === 'true',
								},
								key,
							),
						)
					return ok(
						await broadcasts.mutate(
							caller,
							{ op: 'restore', id, version },
							key,
						),
					)
				}
			}
		} catch (error) {
			if (error instanceof BroadcastError)
				return failure(error.status, error.code, error.message, {
					currentVersion: error.currentVersion,
				})
			if (error instanceof InputError) {
				const issues = error.issues.slice(0, 20).map((issue) =>
					issue.code === 'unrecognized_keys'
						? {
								code: issue.code,
								path: issue.path,
								keys: issue.keys
									.slice(0, 20)
									.map((key) => Array.from(key).slice(0, 100).join('')),
							}
						: { code: issue.code, path: issue.path, message: issue.message },
				)
				const fields = issues.flatMap((issue) => issue.keys ?? []).slice(0, 20)
				return failure(
					400,
					fields.length ? 'unknown-field' : 'invalid-input',
					fields.length
						? `Unknown fields: ${fields.join(', ')}.`
						: 'Check the request fields.',
					{ issues },
				)
			}
			const code =
				error instanceof Error && 'code' in error ? error.code : undefined
			const errno =
				error instanceof Error &&
				'errno' in error &&
				typeof error.errno === 'number'
					? error.errno
					: undefined
			const name =
				error instanceof Error &&
				/^[A-Za-z]{1,32}Error$|^Error$/.test(error.name)
					? error.name
					: 'UnknownError'
			void log.error('broadcast.request_failed', {
				operation,
				name,
				errno,
				code:
					typeof code === 'string' &&
					/^(?:ER_|PROTOCOL_|E[A-Z])[A-Z0-9_]{1,60}$/.test(code)
						? code
						: 'UNKNOWN',
			})
			if (
				(typeof code !== 'string' || !transient.has(code)) &&
				(errno === undefined || !transientErrnos.has(errno))
			)
				return failure(
					500,
					'internal-error',
					'Could not complete this broadcast request.',
				)
			return failure(
				503,
				'unavailable',
				'Broadcasts are unavailable. Retry with the same key.',
			)
		}
	}
}
