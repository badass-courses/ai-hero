import { Effect, Schema as S } from 'effect'

export const id = S.String.check(
	S.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._:~-]{0,190}$/),
)
export const limit = S.Int.check(
	S.isBetween({ minimum: 1, maximum: 100 }),
).pipe(S.withDecodingDefaultKey(Effect.succeed(20)))
export const defaultRange = <T extends S.Literals<readonly string[]>>(
	schema: T,
) => schema.pipe(S.withDecodingDefaultKey(Effect.succeed('30d')))
export const range = S.Literals(['24h', '7d', '30d', '90d', 'all']).pipe(
	defaultRange,
)
export const productWindow = S.Struct({ range, productId: S.optionalKey(id) })
