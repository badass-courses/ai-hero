import { z } from 'zod'
import {
	broadcast,
	broadcastPage,
	broadcastQuery,
	broadcastEdit,
	broadcastCreate,
	broadcastResults,
	broadcastVersion,
	broadcastVersions,
	idempotencyKey,
	revision,
	broadcastDiscard,
} from './schema'

export function broadcastPaths(
	schema: (input: z.ZodType) => Record<string, unknown>,
) {
	const path = (name: string, input: z.ZodType) => ({
		name,
		in: 'path',
		required: true,
		schema: schema(input),
	})
	const id = path('id', z.string())
	const key = {
		name: 'Idempotency-Key',
		in: 'header',
		required: false,
		schema: schema(idempotencyKey),
		description:
			'Reuse with the same input for the original answer. Different content returns 409.',
	}
	const expected = {
		name: 'X-AIH-Expected-Revision',
		in: 'header',
		required: true,
		schema: schema(revision),
		description: 'The version number you loaded.',
	}
	const change = [id, key, expected]
	const query = (input: z.ZodObject) =>
		Object.entries(input.shape).map(([name, value]) => ({
			name,
			in: 'query',
			schema:
				name === 'endsApproval'
					? { type: 'boolean', default: false }
					: schema(value as z.ZodType),
		}))
	const content = (input: z.ZodType) => ({
		'application/json': { schema: schema(input) },
	})
	const error = z.object({
		error: z.string(),
		code: z.string(),
		docs: z.string(),
		issues: z.array(z.unknown()).optional(),
		currentVersion: z.int().optional(),
	})
	function operation(
		operationId: string,
		summary: string,
		output: z.ZodType,
		parameters: object[],
		body?: z.ZodType,
	) {
		const write = parameters.includes(key)
		const scope = write ? 'email:write' : 'email:read'
		const errors: Record<number, string> = {
			400: 'Invalid input',
			401: 'Sign in or use a valid token',
			403: 'Scope missing',
			404: 'Not found',
			429: 'Too many requests',
			500: 'Internal error',
			503: 'Try again',
		}
		if (write) errors[409] = 'Stale version or reused key'
		if (parameters.includes(expected)) {
			errors[422] =
				'Read-only, wrong status, or history-full: start a new draft from this one.'
			errors[428] = 'Version required'
		}
		return {
			operationId,
			summary,
			...(body === broadcastCreate
				? {
						description:
							'Creating from text requires email:write. Copying with from requires both email:write and email:read.',
					}
				: {}),
			tags: ['Broadcasts'],
			security: [{ bearerAuth: [] }],
			'x-required-scopes':
				body === broadcastCreate ? [scope, 'email:read'] : [scope],
			'x-scope-requirements': `PAT: ${scope}.${body === broadcastCreate ? ' Copying from a broadcast also requires email:read.' : ''} Admin sessions also accepted. No device tokens.`,
			parameters,
			...(body
				? { requestBody: { required: true, content: content(body) } }
				: {}),
			responses: {
				...Object.fromEntries(
					Object.entries(errors).map(([code, description]) => [
						code,
						{
							description,
							content: content(error),
							...(code === '429'
								? {
										headers: {
											'Retry-After': {
												schema: { type: 'integer' },
												description: 'Seconds until retry.',
											},
										},
									}
								: {}),
						},
					]),
				),
				[body === broadcastCreate ? 201 : 200]: {
					description: summary,
					content: content(output),
				},
			},
		}
	}
	return {
		'/api/broadcasts': {
			get: operation(
				'listBroadcasts',
				'List broadcasts, most recently changed first',
				broadcastPage,
				query(broadcastQuery),
			),
			post: operation(
				'createBroadcast',
				'Create a draft from text or an existing version',
				broadcast,
				[key],
				broadcastCreate,
			),
		},
		'/api/broadcasts/{id}': {
			get: operation('getBroadcast', 'Read the latest version', broadcast, [
				id,
			]),
			patch: operation(
				'editBroadcast',
				'Save a new version',
				broadcast,
				change,
				broadcastEdit,
			),
			delete: operation('discardBroadcast', 'Discard a draft', broadcast, [
				...change,
				...query(broadcastDiscard),
			]),
		},
		'/api/broadcasts/{id}/restore': {
			post: operation(
				'restoreBroadcast',
				'Restore a discarded draft',
				broadcast,
				change,
			),
		},
		'/api/broadcasts/{id}/versions': {
			get: operation(
				'listBroadcastVersions',
				'List versions, newest first',
				broadcastVersions,
				[id],
			),
		},
		'/api/broadcasts/{id}/versions/{version}': {
			get: operation(
				'getBroadcastVersion',
				'Read one version',
				broadcastVersion,
				[id, path('version', z.int().positive())],
			),
		},
		'/api/broadcasts/{id}/results': {
			get: operation(
				'getBroadcastResults',
				'Read archived totals',
				broadcastResults,
				[id],
			),
		},
	}
}
