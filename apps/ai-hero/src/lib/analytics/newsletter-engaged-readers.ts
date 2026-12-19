import { Schema as S, SchemaIssue } from 'effect'

import { log } from '@/server/logger'
import { parseDrovrSignupDeliveryConfig } from '../subscriber-marketing/drovr-doi-signup'
import {
	DEFAULT_READER_WINDOWS,
	DrovrReaderCoverage,
	DrovrReaderEnvelope,
	DrovrReaderRange,
	DrovrReaderUnknown,
	DrovrReaderWindow,
	ReaderWindows,
	readerTimestamp,
	type EngagedReaders,
} from './engaged-readers-contract'

// drovr stops the click scan at 15s; leave time for it to return an explicit
// unknown section before treating the HTTP call itself as unavailable.
export const ENGAGED_READERS_TIMEOUT_MS = 20_000
const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1({
	leafHook: () => '',
	checkHook: () => '',
})
const source = 'drovr' as const

async function decodeReport(
	payload: unknown,
	requested: readonly number[],
): Promise<EngagedReaders | null> {
	const badFields = new Set<string>()
	const decode = <A extends S.ConstraintDecoder<unknown>>(
		schema: A,
		input: unknown,
		prefix?: string,
	): A['Type'] | undefined => {
		const result = S.decodeUnknownResult(schema, { errors: 'all' })(input)
		if (result._tag === 'Success') return result.success
		if (prefix) {
			for (const { path } of formatIssue(result.failure.issue).issues) {
				const field = path?.[0]
				badFields.add(typeof field === 'string' ? `${prefix}.${field}` : prefix)
			}
		}
		return undefined
	}
	const report = decode(DrovrReaderEnvelope, payload, 'report')
	const flush = () =>
		Promise.allSettled(
			[...badFields].map((field) =>
				log.warn('analytics.engaged-readers.invalid-field', { field }),
			),
		)
	if (!report) {
		await flush()
		return null
	}

	const unknownEvidence = (input: unknown, field: string) => {
		const unknown = decode(DrovrReaderUnknown, input)
		const time = readerTimestamp(unknown?.asOf)
		return {
			status: 'unknown' as const,
			asOf: time._tag === 'Some' ? time.value : null,
			source,
			reason: unknown
				? 'Drovr did not report this section. Retry shortly.'
				: `Drovr did not return usable ${field} evidence. Retry shortly.`,
		}
	}
	// Prefer the explicit unknown variant before diagnosing malformed known data.
	const coverage = decode(DrovrReaderUnknown, report.coverage)
		? undefined
		: decode(DrovrReaderCoverage, report.coverage, 'coverage')
	const range = (
		input: unknown,
		field: 'current' | 'prior',
	): EngagedReaders['windows'][number]['current'] => {
		const known = decode(DrovrReaderUnknown, input)
			? undefined
			: decode(DrovrReaderRange, input, field)
		return known
			? { ...known, source }
			: {
					...unknownEvidence(input, field),
					from: null,
					until: null,
					readers: null,
					unclassifiedClicks: null,
					partial: null,
				}
	}
	const rows = new Map<number, typeof DrovrReaderWindow.Type | null>()
	for (const raw of report.windows) {
		const row = decode(DrovrReaderWindow, raw, 'windows')
		if (!row || !requested.includes(row.days)) continue
		// Duplicate windows are ambiguous. Never select a count from either row.
		rows.set(row.days, rows.has(row.days) ? null : row)
	}
	const windows = requested.map((days) => {
		const row = rows.get(days)
		if (!row) badFields.add('windows.days')
		return {
			days,
			current: range(row?.current, 'current'),
			prior: range(row?.prior, 'prior'),
		}
	})
	await flush()
	return {
		asOf: report.asOf,
		tenantId: report.tenantId,
		coverage: coverage
			? { ...coverage, source }
			: {
					...unknownEvidence(report.coverage, 'coverage'),
					coverageStart: null,
				},
		windows,
	}
}

export async function getNewsletterEngagedReaders({
	windows = DEFAULT_READER_WINDOWS,
	env = process.env,
}: {
	windows?: readonly number[]
	env?: Record<string, string | undefined>
} = {}): Promise<EngagedReaders | null> {
	try {
		const config = parseDrovrSignupDeliveryConfig(env)
		if (!config || new URL(config.baseUrl).protocol !== 'https:') return null
		const requested = S.decodeUnknownSync(ReaderWindows)(windows)
		const response = await fetch(`${config.baseUrl}/engaged_readers`, {
			method: 'POST',
			headers: {
				accept: 'application/json',
				'content-type': 'application/json',
				authorization: `Bearer ${config.apiKey}`,
			},
			body: JSON.stringify({ windows: requested }),
			cache: 'no-store',
			redirect: 'error',
			signal: AbortSignal.timeout(ENGAGED_READERS_TIMEOUT_MS),
		})
		if (!response.ok) return null
		return await decodeReport(await response.json(), requested)
	} catch {
		return null
	}
}
