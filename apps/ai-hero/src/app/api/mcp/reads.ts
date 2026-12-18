import {
	defineContract,
	implement,
	type InputSchema,
	type PlainSchema,
} from '@rat-stack/capability/define'
import { Context, Effect, Schema as S } from 'effect'

export type QueryMeta = { queryTimeMs: number; truncated: boolean }
export const ReportMeta = Context.Reference<(meta: QueryMeta) => void>(
	'aihero/ReportMeta',
	{ defaultValue: () => () => {} },
)
export const surfaces = ['http', 'mcp'] as const
export type Domain = 'analytics' | 'cms' | 'drovr' | 'local'
export class ReadError extends S.TaggedError<ReadError>()('ReadError', {
	code: S.Literals([
		'unavailable',
		'refused',
		'not_found',
		'invalid_arguments',
	]),
}) {
	override get message() {
		return this.code
	}
}

export function contract<
	const Name extends string,
	Input extends InputSchema,
	Output extends PlainSchema,
>(domain: Domain, name: Name, description: string, input: Input, data: Output) {
	return defineContract(name, {
		description,
		input,
		output: S.Struct({ data }),
		failure: ReadError,
		authorization: {
			action: `aihero:${domain}:${name}`,
			policyClass: 'invoke',
			surfaces,
		},
		annotations: { readOnly: true, idempotent: true },
	})
}

// Providers can fail with private diagnostics. Only these declared codes cross the boundary.
export function read<
	const Name extends string,
	Input extends InputSchema,
	Output extends PlainSchema,
>(
	domain: Domain,
	name: Name,
	description: string,
	input: Input,
	output: Output,
	run: (
		input: Input['Type'],
		report: (meta: QueryMeta) => void,
	) => Promise<unknown>,
) {
	const spec = contract(domain, name, description, input, output)
	return implement(spec, (args) =>
		Effect.flatMap(ReportMeta, (report) =>
			Effect.tryPromise({
				try: () => run(args, report),
				catch: (cause) =>
					cause instanceof ReadError
						? cause
						: new ReadError({ code: 'unavailable' }),
			}),
		).pipe(
			Effect.flatMap((data) =>
				S.decodeUnknownEffect(spec.output)({ data }).pipe(
					Effect.mapError(() => new ReadError({ code: 'unavailable' })),
				),
			),
		),
	)
}
