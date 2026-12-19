import { Schema as S } from 'effect'

import { parseDrovrSignupDeliveryConfig } from '../subscriber-marketing/drovr-doi-signup'
import {
	DEFAULT_READER_WINDOWS,
	DrovrEngagedReaders,
	ReaderWindows,
	type EngagedReaders,
} from './engaged-readers-contract'

// drovr stops the click scan at 15s; leave time for it to return an explicit
// unknown section before treating the HTTP call itself as unavailable.
export const ENGAGED_READERS_TIMEOUT_MS = 20_000
const unknownEvidence = {
	source: 'drovr',
	reason: 'Drovr did not report this section. Retry shortly.',
} as const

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
		const result = S.decodeUnknownSync(DrovrEngagedReaders)(
			await response.json(),
		)
		if (
			result.windows.length !== requested.length ||
			result.windows.some(({ days }, index) => days !== requested[index])
		)
			return null
		const range = (
			section: (typeof result.windows)[number]['current'],
		): EngagedReaders['windows'][number]['current'] =>
			section.status === 'known'
				? { ...section, source: 'drovr' }
				: {
						...section,
						...unknownEvidence,
						from: null,
						until: null,
						readers: null,
						unclassifiedClicks: null,
						partial: null,
					}
		return {
			...result,
			coverage:
				result.coverage.status === 'known'
					? { ...result.coverage, source: 'drovr' }
					: { ...result.coverage, ...unknownEvidence, coverageStart: null },
			windows: result.windows.map(({ days, current, prior }) => ({
				days,
				current: range(current),
				prior: range(prior),
			})),
		}
	} catch {
		return null
	}
}
