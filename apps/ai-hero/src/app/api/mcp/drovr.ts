import { z } from 'zod'
import {
	getNewsletterSignups,
	SignupCounts,
} from '@/lib/analytics/newsletter-signups'
import { SIGNUP_RANGES } from '@/lib/analytics/newsletter-signups-series'
import { EngagementRow } from '@/lib/reporting-owned'
import { action, cartridge, ReadError } from './composition'
import { id } from './inputs'

const tenantId = z.literal('org-aihero')
const asOf = z.iso.datetime({ offset: true })
const count = z.int().nonnegative()
const tier = 'owner-aggregate-read'
const journey = 'crash-course-evergreen-offer'
const aggregateKeyPrefix = 'drovr_ag_'

function config() {
	const key = process.env.DROVR_AGGREGATE_KEY_ORG_AIHERO?.trim()
	const base = process.env.DROVR_API_BASE_URL?.trim().replace(/\/+$/, '')
	if (
		!key ||
		!key.startsWith(aggregateKeyPrefix) ||
		key.length <= aggregateKeyPrefix.length ||
		!base ||
		new URL(base).protocol !== 'https:'
	)
		throw new ReadError('unavailable')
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
	options: { body?: object; query?: Record<string, string> } = {},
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
			signal: AbortSignal.timeout(10000),
		})
		if ([401, 403, 422].includes(response.status))
			throw new ReadError('refused')
		if (!response.ok) throw new ReadError('unavailable')
		return schema.parse(await response.json())
	} catch (error) {
		if (error instanceof ReadError) throw error
		throw new ReadError('unavailable')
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
			bound: z.enum(['exact', 'at-or-before']),
		}),
	]),
	windows: z
		.array(z.object({ days: count, current: readers, prior: readers }))
		.length(1),
})
const day = z.iso.date()
const windowInput = (maxDays: number) =>
	z
		.strictObject({ from: day, to: day })
		.refine(
			({ from, to }) =>
				from <= to && Date.parse(to) - Date.parse(from) < maxDays * 86400000,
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
		throw new ReadError('unavailable')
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

export const drovr = cartridge({
	audience_total: action(
		tier,
		'Last completed mailable audience census and its timestamp.',
		z.strictObject({}),
		async () => {
			const { total, asOf: time } = await read(
				'/audience-total',
				z.object({ tenantId, asOf, total: count }),
			)
			return { total, asOf: time }
		},
	),
	engaged_readers: action(
		tier,
		'Distinct newsletter clickers in the current and prior window. 180 days requires upstream support.',
		z.strictObject({
			days: z.union([z.literal(30), z.literal(90), z.literal(180)]),
		}),
		async ({ days }) => {
			const data = await read('/engaged_readers', engaged, {
				body: { windows: [days] },
			})
			const row = data.windows[0]
			if (row?.days !== days || row.current.status === 'unknown')
				throw new ReadError('unavailable')
			return { asOf: data.asOf, coverage: data.coverage, ...row }
		},
	),
	broadcast_engagement: action(
		tier,
		'Aggregate delivery, opens, clicks and unsubscribes for up to 50 broadcast IDs.',
		z.strictObject({
			broadcastIds: z
				.array(id)
				.min(1)
				.max(50)
				.refine((ids) => new Set(ids).size === ids.length),
		}),
		async ({ broadcastIds }) => {
			const data = await read(
				'/broadcast_engagement',
				z.object({ tenantId, asOf, broadcasts: z.array(EngagementRow) }),
				{ body: { tenantId: 'org-aihero', broadcastIds } },
			)
			const ids = data.broadcasts.map((row) => row.broadcastId)
			if (
				ids.length !== broadcastIds.length ||
				!broadcastIds.every((key) => ids.includes(key)) ||
				data.broadcasts.every((row) => row.status === 'unknown')
			)
				throw new ReadError('unavailable')
			return { asOf: data.asOf, broadcasts: data.broadcasts.map(engagement) }
		},
	),
	signup_counts: action(
		tier,
		'Daily subscription, confirmation and unsubscribe counts. Inclusive UTC dates, up to 31 days. Missing days are unknown.',
		windowInput(31),
		async (input) => {
			const data = await read('/signup-counts', SignupCounts, { query: input })
			checkWindow(data, input)
			if (
				!data.days.length ||
				new Set(data.days.map((row) => row.day)).size !== data.days.length
			)
				throw new ReadError('unavailable')
			return { asOf: data.asOf, days: data.days }
		},
	),
	journey_funnel: action(
		tier,
		'Evergreen offer funnel by cohort day and journey version. Inclusive UTC dates, up to 92 days.',
		windowInput(92),
		async (input) => {
			const data = await read('/journey-funnel', funnel, {
				query: { ...input, journey },
			})
			checkWindow(data, input)
			return data
		},
	),
	newsletter_signups: action(
		tier,
		'Newsletter signup series with frozen Kit history and Drovr counts. Check coverage before using totals.',
		z.strictObject({ range: z.enum(SIGNUP_RANGES).default('30d') }),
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
				throw new ReadError('unavailable')
			return result.data
		},
	),
})
