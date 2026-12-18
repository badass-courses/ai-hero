import { z } from 'zod'

export type Scope = 'analytics:read' | 'content:read' | 'drovr:owner-aggregate'
type Tier =
	| 'aggregate-read'
	| 'owner-aggregate-read'
	| 'published-metadata'
	| 'privileged-content-read'
	| 'person-read'
	| 'write'

const grants = new Map<Tier, Scope>([
	['aggregate-read', 'analytics:read'],
	['owner-aggregate-read', 'drovr:owner-aggregate'],
	['published-metadata', 'content:read'],
	['privileged-content-read', 'content:read'],
])

export class ReadError extends Error {
	constructor(
		readonly code:
			| 'unavailable'
			| 'refused'
			| 'not_found'
			| 'forbidden'
			| 'invalid_arguments',
	) {
		super(code)
	}
}

type Read = (address: string, args: unknown) => Promise<unknown>
type Action = {
	tier: Tier
	description: string
	input: z.ZodObject
	sources: readonly string[]
	invoke: (
		args: unknown,
		read: Read,
		authorize: () => boolean,
	) => Promise<unknown>
}

export function action<Input extends z.ZodObject>(
	tier: Tier,
	description: string,
	input: Input,
	run: (args: z.output<Input>, read: Read) => Promise<unknown>,
	sources: readonly string[] = [],
): Action {
	return {
		tier,
		description,
		input,
		sources,
		async invoke(args, read, authorize) {
			const decoded = input.safeParse(args)
			if (!decoded.success) throw new ReadError('invalid_arguments')
			if (!authorize()) throw new ReadError('forbidden')
			return run(decoded.data, read)
		},
	}
}

type Mount = { leaf: string; action: Action }
export function cartridge<T extends Record<string, Action>>(actions: T) {
	return {
		pick(selection: Record<string, keyof T & string>): Mount[] {
			return Object.entries(selection).map(([leaf, name]) => {
				if (!Object.hasOwn(actions, name))
					throw new Error('Unknown cartridge action')
				return { leaf, action: actions[name]! }
			})
		},
	}
}

const reserved = new Set([
	'execute',
	'search_tools',
	'describe_tools',
	'tools',
	'constructor',
	'prototype',
])
function segment(name: string) {
	if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(name) || reserved.has(name))
		throw new Error('Invalid or reserved MCP name: ' + name)
	return name
}

// Construct once. Only the fixed plan and schemas are shared between requests.
export function composeCartridges(plan: Record<string, Mount[]>) {
	const mounted = new Map<string, Action>()
	for (const [namespace, picks] of Object.entries(plan)) {
		for (const { leaf, action } of picks) {
			const name = segment(namespace) + '__' + segment(leaf)
			if (name.length > 64 || mounted.has(name))
				throw new Error('Invalid or duplicate address: ' + name)
			if (!grants.has(action.tier))
				throw new Error('Excluded or unclassified action: ' + name)
			mounted.set(name, action)
		}
	}

	// Joins are one level deep. Removing a port retires every dependent join.
	for (const [name, action] of mounted) {
		if (action.sources.some((source) => !mounted.has(source)))
			mounted.delete(name)
		else if (
			action.sources.some((source) => mounted.get(source)?.sources.length)
		)
			throw new Error('A join must depend on direct reads')
	}

	return {
		forCaller(scopes: ReadonlySet<Scope>) {
			const allowed = (action: Action) =>
				scopes.has(grants.get(action.tier)!) &&
				action.sources.every((name) =>
					scopes.has(grants.get(mounted.get(name)!.tier)!),
				)

			const call: Read = async (name, args) => {
				const target = mounted.get(name)
				if (!target || !allowed(target)) throw new ReadError('forbidden')
				return target.invoke(
					args,
					(source, input) => {
						// After decoding, check each named port again under this caller.
						if (!target.sources.includes(source))
							throw new ReadError('forbidden')
						return call(source, input)
					},
					() => allowed(target),
				)
			}
			return {
				call,
				list: () =>
					[...mounted]
						.filter(([, tool]) => allowed(tool))
						.map(([name, tool]) => ({
							name,
							description: tool.description,
							inputSchema: z.toJSONSchema(tool.input, {
								io: 'input',
								target: 'draft-7',
							}),
							annotations: {
								readOnlyHint: true,
								destructiveHint: false,
								idempotentHint: true,
							},
						})),
			}
		},
	}
}
