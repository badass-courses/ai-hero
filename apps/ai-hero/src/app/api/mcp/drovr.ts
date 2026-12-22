import { z } from 'zod'
import {
	getNewsletterSignups,
	SignupCounts,
} from '@/lib/analytics/newsletter-signups'
import {
	EngagedReaders,
	ENGAGED_READERS_DESCRIPTION,
	ReaderWindows,
} from '@/lib/analytics/engaged-readers-contract'
import { getNewsletterEngagedReaders } from '@/lib/analytics/newsletter-engaged-readers'
import { SIGNUP_RANGES } from '@/lib/analytics/newsletter-signups-series'
import { EngagementRow } from '@/lib/reporting-owned'
import { resolveDrovrApiBaseUrl } from '@/lib/subscriber-marketing/drovr-unsubscribe-page'
import { cartridge } from '@rat-stack/capability/compose'
import { Schema as S } from 'effect'
import { read as capability, ReadError } from './reads'
import { defaultRange, id } from './inputs'

const tenantId = z.literal('org-aihero')
const asOf = z.iso.datetime({ offset: true })
const count = z.int().nonnegative()

const journey = 'crash-course-evergreen-offer'
const aggregateKeyPrefix = 'drovr_ag_'

function isHttpsUrl(value: string) {
	try {
		return new URL(value).protocol === 'https:'
	} catch {
		return false
	}
}

function config() {
	const key = process.env.DROVR_AGGREGATE_KEY_ORG_AIHERO?.trim()
	const base = resolveDrovrApiBaseUrl(
		process.env as Parameters<typeof resolveDrovrApiBaseUrl>[0],
	)
	if (
		!key ||
		!key.startsWith(aggregateKeyPrefix) ||
		key.length <= aggregateKeyPrefix.length ||
		!base ||
		!isHttpsUrl(base)
	)
		throw new ReadError({ code: 'unavailable' })
	return { key, base }
}

type Endpoint =
	| '/audience-total'
	| '/engaged_readers'
	| '/signup-counts'
	| '/broadcast_engagement'
	| '/journey-funnel'
async function read<T>(
	path: Endpoint,
	schema: z.ZodType<T>,
	options: {
		body?: object
		query?: Record<string, string>
		timeoutMs?: number
	} = {},
) {
	try {
		const { key, base } = config()
		const url = new URL(base + path)
		if (options.query)
			url.search = new URLSearchParams(options.query).toString()
		const response = await fetch(url, {
			method: options.body ? 'POST' : 'GET',
			headers: {
				authorization: 'Bearer ' + key,
				accept: 'application/json',
				...(options.body && { 'content-type': 'application/json' }),
			},
			body: options.body ? JSON.stringify(options.body) : undefined,
			cache: 'no-store',
			redirect: 'error',
			signal: AbortSignal.timeout(options.timeoutMs ?? 10000),
		})
		if ([401, 403, 422].includes(response.status))
			throw new ReadError({ code: 'refused' })
		if (!response.ok) throw new ReadError({ code: 'unavailable' })
		return schema.parse(await response.json())
	} catch (error) {
		if (error instanceof ReadError) throw error
		throw new ReadError({ code: 'unavailable' })
	}
}

const unknownSection = z.object({ status: z.literal('unknown') })
const readers = z.union([
	unknownSection,
	z.object({
		status: z.literal('known'),
		from: asOf,
		until: asOf,
		partial: z.boolean().nullable(),
		readers: count,
	}),
])
const engaged = z.object({
	tenantId,
	asOf,
	coverage: z.union([
		unknownSection,
		z.object({
			status: z.literal('known'),
			coverageStart: asOf.nullable(),
			bound: z.enum(['exact', 'at-or-before']).optional(),
		}),
	]),
	windows: z
		.array(z.object({ days: count, current: readers, prior: readers }))
		.length(1),
})
const day = z.iso.date()
const date = S.String.check(
	S.makeFilter((value) => day.safeParse(value).success),
)
const windowInput = (maxDays: number) =>
	S.Struct({ from: date, to: date }).check(
		S.makeFilter(
			({ from, to }) =>
				from <= to && Date.parse(to) - Date.parse(from) < maxDays * 86400000,
		),
	)
const funnel = z.object({
	journey: z.literal(journey),
	anchor: z.literal('coupon.issued'),
	from: day,
	to: day,
	days: z.array(
		z.object({
			day,
			journeyVersion: count,
			entered: count,
			clicked: count,
			boughtCoupon: count,
			boughtProductMatched: count,
		}),
	),
})
function checkWindow(
	result: { from: string; to: string; days: { day: string }[] },
	input: { from: string; to: string },
) {
	if (
		result.from !== input.from ||
		result.to !== input.to ||
		result.days.some((row) => row.day < input.from || row.day > input.to)
	)
		throw new ReadError({ code: 'unavailable' })
}

// Keep the wire validation shared with reporting, then discard provider text,
// URLs and link labels. Only measured numbers and explicit unknowns survive.
function engagement(row: z.output<typeof EngagementRow>) {
	if (row.status === 'unknown')
		return { broadcastId: row.broadcastId, status: row.status }
	const {
		broadcastId,
		status,
		mail,
		delivery,
		opens,
		clicks,
		unsubscribes,
		rates,
	} = row
	return {
		broadcastId,
		status,
		mail:
			mail.status === 'known'
				? {
						sent: mail.sent,
						captured: mail.captured,
						remaining: mail.remaining,
					}
				: { status: mail.status },
		delivery:
			delivery.status === 'known'
				? {
						delivered: delivery.delivered,
						bounced: delivery.bounced,
						complaints: delivery.complaints,
					}
				: { status: delivery.status },
		opens:
			opens.status === 'known'
				? {
						people: opens.people,
						any: opens.any,
						machineOnly: opens.machineOnly,
						byClass: opens.byClass,
					}
				: { status: opens.status },
		clicks:
			clicks.status === 'known'
				? { people: clicks.people, clicks: clicks.clicks }
				: { status: clicks.status },
		unsubscribes:
			unsubscribes.status === 'known'
				? { count: unsubscribes.count }
				: { status: unsubscribes.status },
		rates: {
			basis: rates.basis,
			denominator: rates.denominator,
			openRate: rates.openRate,
			anyOpenRate: rates.anyOpenRate,
			clickRate: rates.clickRate,
			clickToOpenRate: rates.clickToOpenRate,
		},
	}
}

function combineSignals(
	first: AbortSignal,
	second?: AbortSignal | null,
): AbortSignal {
	if (!second) return first
	if (first.aborted) return first
	if (second.aborted) return second
	const controller = new AbortController()
	const cleanup = () => {
		first.removeEventListener('abort', onFirst)
		second.removeEventListener('abort', onSecond)
	}
	const onFirst = () => {
		cleanup()
		controller.abort(first.reason)
	}
	const onSecond = () => {
		cleanup()
		controller.abort(second.reason)
	}
	first.addEventListener('abort', onFirst, { once: true })
	second.addEventListener('abort', onSecond, { once: true })
	return controller.signal
}

export const drovr = cartridge([
	capability(
		'drovr',
		'audience_total',
		'Last completed mailable audience census and its timestamp.',
		S.Struct({}),
		S.Struct({ total: S.Int, asOf: S.String }),
		async () => {
			const { total, asOf: time } = await read(
				'/audience-total',
				z.object({ tenantId, asOf, total: count }),
			)
			return { total, asOf: time }
		},
	),
	capability(
		'drovr',
		'engaged_readers',
		'Distinct newsletter clickers in the current and prior window. 180 days requires upstream support.',
		S.Struct({ days: S.Literals([30, 90, 180]) }),
		S.Struct({
			asOf: S.String,
			coverage: S.JsonObject,
			days: S.Int,
			current: S.JsonObject,
			prior: S.JsonObject,
		}),
		async ({ days }) => {
			const data = await read('/engaged_readers', engaged, {
				body: { windows: [days] },
			})
			const row = data.windows[0]
			if (row?.days !== days || row.current.status === 'unknown')
				throw new ReadError({ code: 'unavailable' })
			return { asOf: data.asOf, coverage: data.coverage, ...row }
		},
	),
	capability(
		'drovr',
		'broadcast_engagement',
		'Aggregate delivery, opens, clicks and unsubscribes for up to 50 broadcast IDs.',
		S.Struct({
			broadcastIds: S.Array(id).check(S.isBetweenLength(1, 50), S.isUnique()),
		}),
		S.Struct({ asOf: S.String, broadcasts: S.Array(S.JsonObject) }),
		async ({ broadcastIds }) => {
			const data = await read(
				'/broadcast_engagement',
				z.object({ tenantId, asOf, broadcasts: z.array(EngagementRow) }),
				{
					body: { tenantId: 'org-aihero', broadcastIds },
					// A three-broadcast batch has taken 10.5 s.
					timeoutMs: 20000,
				},
			)
			const ids = data.broadcasts.map((row) => row.broadcastId)
			if (
				ids.length !== broadcastIds.length ||
				!broadcastIds.every((key) => ids.includes(key)) ||
				data.broadcasts.every((row) => row.status === 'unknown')
			)
				throw new ReadError({ code: 'unavailable' })
			return { asOf: data.asOf, broadcasts: data.broadcasts.map(engagement) }
		},
	),
	capability(
		'drovr',
		'signup_counts',
		'Daily subscription, confirmation and unsubscribe counts. Inclusive UTC dates, up to 31 days. Missing days are unknown.',
		windowInput(31),
		S.Struct({ asOf: S.String, days: S.Array(S.JsonObject) }),
		async (input) => {
			const data = await read('/signup-counts', SignupCounts, { query: input })
			checkWindow(data, input)
			if (
				!data.days.length ||
				new Set(data.days.map((row) => row.day)).size !== data.days.length
			)
				throw new ReadError({ code: 'unavailable' })
			return { asOf: data.asOf, days: data.days }
		},
	),
	capability(
		'drovr',
		'journey_funnel',
		'Evergreen offer funnel by cohort day and journey version. Inclusive UTC dates, up to 92 days.',
		windowInput(92),
		S.Struct({
			journey: S.Literal(journey),
			anchor: S.Literal('coupon.issued'),
			from: S.String,
			to: S.String,
			days: S.Array(S.JsonObject),
		}),
		async (input) => {
			const data = await read('/journey-funnel', funnel, {
				query: { ...input, journey },
			})
			checkWindow(data, input)
			return data
		},
	),
	capability(
		'drovr',
		'newsletter_engaged_readers',
		ENGAGED_READERS_DESCRIPTION,
		S.Struct({ windows: S.optionalKey(ReaderWindows) }),
		EngagedReaders,
		async ({ windows }) => {
			const { key, base } = config()
			const data = await getNewsletterEngagedReaders({
				windows,
				env: {
					DROVR_API_BASE_URL: base,
					DROVR_API_KEY_ORG_AIHERO: key,
				},
			})
			if (!data) throw new ReadError({ code: 'unavailable' })
			return data
		},
	),
	capability(
		'drovr',
		'newsletter_signups',
		'Newsletter signup series with frozen Kit history and Drovr counts. Check coverage before using totals.',
		S.Struct({ range: S.Literals(SIGNUP_RANGES).pipe(defaultRange) }),
		S.Struct({
			range: S.String,
			from: S.String,
			to: S.String,
			windowDays: S.Int,
			asOf: S.String,
			history: S.JsonObject,
			days: S.Array(S.JsonObject),
			months: S.Array(S.JsonObject),
			sources: S.Array(S.String),
			totals: S.JsonObject,
		}),
		async ({ range }) => {
			const { key, base } = config()
			const deadline = AbortSignal.timeout(45000)
			const result = await getNewsletterSignups({
				range,
				env: {
					DROVR_API_BASE_URL: base,
					DROVR_API_KEY_ORG_AIHERO: key,
					AIH_KIT_SIGNUPS_HISTORY_JSON:
						process.env.AIH_KIT_SIGNUPS_HISTORY_JSON,
				},
				fetcher: (url, init) =>
					fetch(url, {
						...init,
						redirect: 'error',
						signal: combineSignals(deadline, init?.signal),
					}),
			})
			if (
				result.status !== 'available' ||
				!result.data.asOf ||
				!result.data.totals.window.reportedDays
			)
				throw new ReadError({ code: 'unavailable' })
			return result.data
		},
	),
] as const)
