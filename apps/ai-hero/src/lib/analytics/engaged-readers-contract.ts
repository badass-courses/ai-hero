import { Schema as S } from 'effect'
import { z } from 'zod'

export const DEFAULT_READER_WINDOWS = [7, 30, 90] as const
const windowDays = S.Int.check(S.isBetween({ minimum: 1, maximum: 90 }))
export const ReaderWindows = S.Array(windowDays).check(
	S.isBetweenLength(1, 3),
	S.isUnique(),
)
export const READER_WINDOWS_HINT =
	'Use 1 to 3 distinct whole numbers from 1 to 90 (default: 7, 30, 90).'

export function parseReaderWindowsParam(raw: string) {
	if (!/^\d{1,2}(,\d{1,2}){0,2}$/.test(raw)) return undefined
	const parsed = S.decodeUnknownOption(ReaderWindows)(
		raw.split(',').map(Number),
	)
	return parsed._tag === 'Some' ? parsed.value : undefined
}

const instant = z.iso.datetime({ offset: true })
const asOf = S.String.check(
	S.makeFilter((value) => instant.safeParse(value).success),
)
const count = S.Int.check(
	S.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
)
const unknown = { status: S.Literal('unknown'), asOf: S.NullOr(asOf) }
const tenantId = S.String.check(S.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/))
const known = { status: S.Literal('known'), asOf }
const knownCoverage = { ...known, coverageStart: S.NullOr(asOf) }
const knownRange = {
	...known,
	from: asOf,
	until: asOf,
	readers: count,
	unclassifiedClicks: count,
	partial: S.Boolean,
}
const reportSchema = <C extends S.Top, R extends S.Top>(
	coverage: C,
	range: R,
) =>
	S.Struct({
		asOf,
		tenantId,
		coverage,
		windows: S.Array(
			S.Struct({ days: windowDays, current: range, prior: range }),
		),
	})

// Decode the envelope separately so malformed evidence only affects its own section.
export const DrovrReaderEnvelope = S.Struct({
	asOf,
	tenantId,
	coverage: S.optionalKey(S.Unknown),
	windows: S.Array(S.Unknown).check(S.isBetweenLength(0, 3)),
})
export const DrovrReaderWindow = S.Struct({
	days: windowDays,
	current: S.optionalKey(S.Unknown),
	prior: S.optionalKey(S.Unknown),
})
export const DrovrReaderUnknown = S.Struct({
	...unknown,
	asOf: S.NullOr(S.String),
})
export const DrovrReaderCoverage = S.Struct(knownCoverage)
export const DrovrReaderRange = S.Struct(knownRange)
export const readerTimestamp = S.decodeUnknownOption(asOf)
const source = S.Literal('drovr')
const unknownEvidence = { ...unknown, source, reason: S.String }
export const EngagedReaders = reportSchema(
	S.Union([
		S.Struct({ ...knownCoverage, source }),
		S.Struct({ ...unknownEvidence, coverageStart: S.Null }),
	]),
	S.Union([
		S.Struct({ ...knownRange, source }),
		S.Struct({
			...unknownEvidence,
			from: S.Null,
			until: S.Null,
			readers: S.Null,
			unclassifiedClicks: S.Null,
			partial: S.Null,
		}),
	]),
)
export type EngagedReaders = typeof EngagedReaders.Type

export const ENGAGED_READERS_SEMANTICS = [
	'Distinct contacts who clicked at least one link in drovr newsletter or list-send mail, excluding scanner, unsubscribe and preference links. Kit-era clicks are excluded on purpose because they lack scanner verdicts.',
	'Each N-day window compares the latest N days (current) with the preceding N days (prior), using inclusive from and exclusive until. Read asOf and coverage.coverageStart before interpreting the counts.',
	'Unknown is not zero: an unknown section has null measurements and a reason. A partial range starts before click coverage or at the retention boundary and is not comparable. With 180-day retention, the 90-day prior range is partial; trust the returned flags.',
] as const
export const ENGAGED_READERS_DESCRIPTION = `Engaged newsletter readers, counts only. ${READER_WINDOWS_HINT} ${ENGAGED_READERS_SEMANTICS.join(' ')}`
