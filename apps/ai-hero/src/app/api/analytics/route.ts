import { NextRequest, NextResponse } from 'next/server'
import * as analytics from '@/lib/analytics'
import {
	parseReaderWindowsParam,
	READER_WINDOWS_HINT,
} from '@/lib/analytics/engaged-readers-contract'
import { promoWindow } from '@/lib/analytics/promos'
import type { AnalyticsRange, SurfaceEntry, SurfaceName } from '@/lib/analytics'
import { getUserAbilityForRequest } from '@/server/ability-for-request'
import { log } from '@/server/logger'
import { withSkill } from '@/server/with-skill'
import { learningTeamMembersResponse } from './team-members'
import {
	ANALYTICS_AGENT_INSTRUCTIONS,
	getAnalyticsAgentSchema,
	getRevenueSurfaceSchema,
} from './agent-contract'

// newsletter/signups reads drovr a week at a time, 10 s per call, and only
// for days after the frozen Kit series, so even range=all makes few calls.
export const maxDuration = 60

type ApiAnalyticsRange = AnalyticsRange | '180d' | '365d'

const VALID_RANGES = new Set<ApiAnalyticsRange>([
	'24h',
	'7d',
	'30d',
	'90d',
	'180d',
	'365d',
	'all',
])
const RANGE_OPTIONS: ApiAnalyticsRange[] = [
	'24h',
	'7d',
	'30d',
	'90d',
	'180d',
	'365d',
	'all',
]
const catalog = analytics.getCatalog()
const catalogByName = Object.fromEntries(
	catalog.map((entry) => [entry.name, entry]),
) as Record<SurfaceName, SurfaceEntry>

const CATEGORY_SUGGESTIONS: Record<SurfaceEntry['category'], SurfaceName[]> = {
	revenue: [
		'revenue/daily',
		'revenue/products',
		'attribution/sources',
		'correlation/traffic-revenue',
	],
	attribution: [
		'attribution/funnel',
		'attribution/sources',
		'attribution/coverage',
		'attribution/commerce-lanes',
		'attribution/email-campaigns/strict',
		'attribution/checkout-survey-fallback',
		'correlation/traffic-revenue',
	],
	traffic: [
		'traffic/daily',
		'traffic/sources',
		'correlation/traffic-revenue',
		'correlation/youtube-revenue',
	],
	youtube: [
		'youtube/videos',
		'youtube/daily',
		'youtube/sources',
		'correlation/youtube-revenue',
	],
	correlation: [
		'summary',
		'attribution/funnel',
		'youtube',
		'correlation/survey-revenue',
		'correlation/survey-revenue/product',
	],
	survey: [
		'surveys',
		'surveys/list',
		'surveys/daily',
		'surveys/questions',
		'correlation/survey-revenue/product',
		'attribution/checkout-survey-fallback',
	],
	'value-path': [
		'value-paths/summary',
		'surveys/questions',
		'attribution/email-campaigns/strict',
		'attribution/shortlinks',
	],
	learning: ['summary', 'revenue/products', 'purchases/recent'],
	newsletter: ['attribution/funnel', 'attribution/sources', 'summary'],
}

const corsHeaders = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

function parseRange(raw?: string | null): ApiAnalyticsRange {
	if (raw && VALID_RANGES.has(raw as ApiAnalyticsRange)) {
		return raw as ApiAnalyticsRange
	}

	return '30d'
}

function getMeta(
	data: unknown,
	queryTimeMs: number,
	truncated: boolean,
	options: {
		limit: number
		offset: number
		surface: SurfaceName
		range: ApiAnalyticsRange
		totalMatchingRows?: number
	},
) {
	const rowCount = Array.isArray(data) ? data.length : 1
	const hasMore =
		options.totalMatchingRows !== undefined
			? options.offset + rowCount < options.totalMatchingRows
			: rowCount === options.limit
	return {
		totalRows: rowCount,
		truncated,
		queryTimeMs,
		pagination:
			options.surface === 'surveys/responses' ||
			options.surface === 'purchases/recent'
				? {
						limit: options.limit,
						offset: options.offset,
						returnedRows: rowCount,
						totalMatchingRows: options.totalMatchingRows,
						hasMore,
						nextOffset: hasMore ? options.offset + rowCount : null,
						previousOffset:
							options.offset > 0
								? Math.max(0, options.offset - options.limit)
								: null,
					}
				: undefined,
	}
}

function buildContextualNextActions(
	surface: SurfaceName,
	range: ApiAnalyticsRange,
	options: {
		limit?: number
		offset?: number
		nextOffset?: number | null
		productId?: string
	} = {},
) {
	const entry = catalogByName[surface]
	const suggestions = CATEGORY_SUGGESTIONS[entry.category] ?? []

	const actions: Array<{
		command: string
		description: string
		params?: Record<string, unknown>
	}> = suggestions
		.filter((name) => name !== surface)
		.slice(0, 4)
		.map((name) => {
			// Only newsletter/signups takes 365d; the others get the nearest range.
			const nextRange = range === '365d' ? 'all' : range
			const searchParams = new URLSearchParams({
				surface: name,
				range: nextRange,
			})
			if (options.productId) {
				searchParams.set('productId', options.productId)
			}
			return {
				command: `GET /api/analytics?${searchParams.toString()}`,
				description: catalogByName[name].description,
				params: {
					range: {
						value: nextRange,
						enum: RANGE_OPTIONS,
					},
					...(options.productId
						? { productId: { value: options.productId } }
						: {}),
				},
			}
		})

	const paginated =
		surface === 'surveys/responses' || surface === 'purchases/recent'
	if (paginated) {
		const limit = options.limit ?? (surface === 'surveys/responses' ? 100 : 20)
		const offset = options.offset ?? 0
		const max = surface === 'surveys/responses' ? 1000 : 100
		const noun =
			surface === 'surveys/responses' ? 'survey response rows' : 'purchases'

		const paginationAction = (nextOffset: number, description: string) => {
			const searchParams = new URLSearchParams({
				surface,
				range,
				limit: String(limit),
				offset: String(nextOffset),
			})
			if (options.productId) {
				searchParams.set('productId', options.productId)
			}
			return {
				command: `GET /api/analytics?${searchParams.toString()}`,
				description,
				params: {
					range: { value: range, enum: RANGE_OPTIONS },
					limit: { value: limit, max },
					offset: { value: nextOffset },
					...(options.productId
						? { productId: { value: options.productId } }
						: {}),
				},
			}
		}

		if (options.nextOffset !== null && options.nextOffset !== undefined) {
			actions.unshift(
				paginationAction(options.nextOffset, `Fetch the next page of ${noun}`),
			)
		}
		if (offset > 0) {
			actions.unshift(
				paginationAction(
					Math.max(0, offset - limit),
					`Fetch the previous page of ${noun}`,
				),
			)
		}
	}

	return actions
}

export const OPTIONS = () => NextResponse.json({}, { headers: corsHeaders })

export const GET = withSkill(async (request: NextRequest) => {
	let ability: Awaited<ReturnType<typeof getUserAbilityForRequest>>['ability']
	let user: Awaited<ReturnType<typeof getUserAbilityForRequest>>['user']

	const deviceAuth = await getUserAbilityForRequest(request)
	// A failed PAT must never fall through to an ambient admin session.
	const isPat =
		deviceAuth.authMethod === 'personal-access-token' ||
		/(?:^|\s)aih_pat_/i.test(request.headers.get('authorization') ?? '')
	const pat = isPat
		? await (
				await import('../mcp/analytics-http')
			).analyticsView(request, deviceAuth, corsHeaders)
		: undefined
	if (pat instanceof Response) return pat
	const canAccessAnalytics = (a: typeof ability) =>
		a?.can('manage', 'all') || a?.can('view', 'Analytics')

	if (pat || (deviceAuth.ability && canAccessAnalytics(deviceAuth.ability))) {
		ability = deviceAuth.ability
		user = deviceAuth.user
	} else {
		const { getServerAuthSession } = await import('@/server/auth')
		const sessionAuth = await getServerAuthSession()
		ability = sessionAuth.ability
		user = sessionAuth.session?.user ?? null
	}

	if (!pat && (!ability || !canAccessAnalytics(ability))) {
		void log.warn('api.analytics.access-denied', {
			userId: (user as any)?.id ?? null,
			email: (user as any)?.email ?? null,
			authMethod: deviceAuth.user ? 'device_token' : 'session',
			hasAbility: !!ability,
		})
		return NextResponse.json(
			{
				ok: false,
				endpoint: '/api/analytics',
				error: {
					message: 'Unauthorized',
					code: 'AUTH_REQUIRED',
				},
				fix: 'Sign in with an account that has analytics access, open /admin/analytics, and choose Copy agent prompt to get a fresh read-only token.',
				next_actions: [
					{
						command: 'GET /login',
						description: 'Sign in with an account that has analytics access',
					},
					{
						command: 'GET /admin/analytics',
						description:
							'In your signed-in browser, choose Copy agent prompt. Retry with the new Bearer token.',
					},
				],
			},
			{ status: 401, headers: corsHeaders },
		)
	}

	const requestUrl = new URL(request.url)
	const { searchParams } = requestUrl
	const rawSurface = searchParams.get('surface')

	if (pat) {
		if (!rawSurface) {
			const surfaces = pat.catalog(catalog)
			const names = surfaces.map((e) => e.name)
			const base = getAnalyticsAgentSchema(names)
			return NextResponse.json(
				{
					ok: true,
					endpoint: '/api/analytics',
					description: 'Aggregate analytics available to this token',
					notes: pat.instructions,
					surfaces,
					agent_instructions: pat.instructions,
					schema: {
						version: base.version,
						dialect: base.dialect,
						query: {
							type: 'object',
							required: ['surface'],
							properties: { surface: base.query.properties.surface },
						},
						surfaces: Object.fromEntries(
							names.map((name) => [name, pat.schema(name)]),
						),
					},
					_links: { self: { href: requestUrl.origin + requestUrl.pathname } },
					next_actions: [
						{
							command: 'GET /api/analytics?surface=summary&range=30d',
							description: 'Read paid purchase totals',
							params: { surface: { required: true, enum: names } },
						},
					],
				},
				{
					headers: {
						...corsHeaders,
						'Cache-Control': 'private, no-store',
						Vary: 'Authorization',
					},
				},
			)
		}
		if (!pat.has(rawSurface)) return pat.reject(403, 'FORBIDDEN')
	}
	if (!rawSurface) {
		return NextResponse.json(
			{
				ok: true,
				endpoint: '/api/analytics',
				description:
					'AI Hero analytics, revenue, attribution, traffic, YouTube, and content correlation',
				notes: [
					'Paid campaign and email-course funnel metrics are available at GET /api/analytics/ads-course?productId=email-course&range=today.',
					'The traffic surface includes GA4 device category, operating system, and screen resolution breakdowns with session percentages.',
					'Use range=180d only for GA4 traffic surfaces. Non-GA4 surfaces intentionally reject it.',
					'Use range=365d only for newsletter/signups. Other surfaces reject it.',
					'Attribution coverage includes quality lanes when the database provider exposes them. Coverage does not mean clean first-touch attribution.',
					'GA4 conversion writes return safe receipts in Inngest logs, but GA4 is not the revenue source of truth.',
					'YouTube surfaces are useful for correlation/content analysis but lag by about 48 hours.',
				],
				surfaces: catalog,
				agent_instructions: ANALYTICS_AGENT_INSTRUCTIONS,
				schema: getAnalyticsAgentSchema(catalog.map((entry) => entry.name)),
				_links: {
					self: { href: `${requestUrl.origin}${requestUrl.pathname}` },
				},
				next_actions: [
					{
						command:
							'GET /api/analytics/ads-course?productId=email-course&range=today',
						description:
							'Read matching Google Ads economics and email-course funnel metrics',
					},
					{
						command:
							'GET /api/analytics?surface=<surface>&range=<range>&limit=<limit>&offset=<offset>&productId=<productId>',
						description: 'Query a specific analytics surface',
						params: {
							surface: {
								required: true,
								enum: catalog.map((entry) => entry.name),
								description: 'Analytics surface to query',
							},
							range: {
								default: '30d',
								enum: RANGE_OPTIONS,
								description: 'Time range',
							},
							limit: {
								default: '20',
								description:
									'Max rows for surfaces that support it. Max 100 generally, max 1000 for surveys/responses.',
							},
							offset: {
								default: '0',
								description:
									'Row offset for paginated surfaces such as surveys/responses',
							},
							productId: {
								required: false,
								description:
									'Optional product filter for product-aware revenue, purchase, and attribution surfaces',
							},
							purchaseId: {
								required: false,
								description: 'Required for attribution/checkout-receipt',
							},
							surveyId: {
								required: false,
								description:
									'Optional survey ID filter for product survey correlation',
							},
							surveySlug: {
								required: false,
								description:
									'Optional survey slug filter for product survey correlation',
							},
							questionId: {
								required: false,
								description:
									'Optional question ID filter for product survey correlation',
							},
						},
					},
				],
			},
			{ headers: corsHeaders },
		)
	}

	if (!(rawSurface in catalogByName)) {
		return NextResponse.json(
			{
				ok: false,
				endpoint: '/api/analytics',
				error: {
					message: `Unknown surface: ${rawSurface}`,
					code: 'INVALID_SURFACE',
				},
				fix: 'Hit GET /api/analytics with no params for the full surface catalog.',
				next_actions: [
					{
						command: 'GET /api/analytics',
						description: 'Browse the full analytics surface catalog',
					},
				],
			},
			{ status: 400, headers: corsHeaders },
		)
	}

	const surface = rawSurface as SurfaceName
	const range = parseRange(searchParams.get('range'))
	const windowsParam = searchParams.get('windows')
	const windows =
		windowsParam === null ? undefined : parseReaderWindowsParam(windowsParam)
	if (
		windowsParam !== null &&
		(surface !== 'newsletter/engaged-readers' ||
			!windows ||
			searchParams.getAll('windows').length !== 1)
	) {
		return NextResponse.json(
			{
				ok: false,
				surface,
				error: {
					code: 'INVALID_WINDOWS',
					message:
						'Pass windows as a comma-separated list only for newsletter/engaged-readers. ' +
						READER_WINDOWS_HINT,
				},
			},
			{ status: 400, headers: corsHeaders },
		)
	}

	if (range === '180d' && catalogByName[surface].provider !== 'ga4') {
		return NextResponse.json(
			{
				ok: false,
				endpoint: '/api/analytics',
				surface,
				error: {
					message: 'range=180d is only supported for GA4 traffic surfaces',
					code: 'INVALID_RANGE_FOR_SURFACE',
				},
				fix: 'Use a traffic surface, or use range=90d/all for non-traffic analytics.',
				next_actions: [
					{
						command: 'GET /api/analytics?surface=traffic&range=180d',
						description:
							'Fetch the six-month GA4 traffic overview with device, OS, and screen resolution breakdowns',
					},
				],
			},
			{ status: 400, headers: corsHeaders },
		)
	}

	if (range === '365d' && surface !== 'newsletter/signups') {
		return NextResponse.json(
			{
				ok: false,
				endpoint: '/api/analytics',
				surface,
				error: {
					message: 'range=365d is only supported for newsletter/signups',
					code: 'INVALID_RANGE_FOR_SURFACE',
				},
				fix: 'Use range=90d/all for this surface.',
				next_actions: [
					{
						command: 'GET /api/analytics?surface=newsletter/signups&range=365d',
						description:
							'Fetch the last 12 months of newsletter signups by UTC day and month',
					},
				],
			},
			{ status: 400, headers: corsHeaders },
		)
	}

	const requestedLimit = Number(searchParams.get('limit') ?? 20)
	const limit = Math.min(
		Number.isFinite(requestedLimit) && requestedLimit > 0 ? requestedLimit : 20,
		surface === 'surveys/responses' ? 1000 : 100,
	)
	const requestedOffset = Number(searchParams.get('offset') ?? 0)
	const offset =
		Number.isFinite(requestedOffset) && requestedOffset > 0
			? Math.floor(requestedOffset)
			: 0

	const from = searchParams.get('from') ?? undefined
	const to = searchParams.get('to') ?? undefined
	if (
		surface === 'revenue/promos' ||
		surface === 'funnel/evergreen' ||
		from !== undefined ||
		to !== undefined
	) {
		try {
			if (surface !== 'revenue/promos' && surface !== 'funnel/evergreen')
				throw new Error(
					'from/to are only supported for revenue/promos and funnel/evergreen',
				)
			promoWindow({ from, to, range: range as AnalyticsRange })
		} catch (error) {
			return NextResponse.json(
				{
					ok: false,
					error: {
						code: 'INVALID_WINDOW',
						message: error instanceof Error ? error.message : 'Invalid window',
					},
				},
				{ status: 400, headers: corsHeaders },
			)
		}
	}
	const productId = searchParams.get('productId') ?? undefined
	if (surface === 'learning/progress' && !productId) {
		return NextResponse.json(
			{
				ok: false,
				endpoint: '/api/analytics',
				surface,
				error: {
					message: 'learning/progress requires productId',
					code: 'PRODUCT_REQUIRED',
				},
				fix: 'Pass productId, for example a cohort or self-paced course product id.',
				next_actions: [
					{
						command: 'GET /api/analytics?surface=revenue/products&range=all',
						description: 'List product ids with revenue',
					},
				],
			},
			{ status: 400, headers: corsHeaders },
		)
	}
	const teamId = searchParams.get('teamId') ?? undefined
	if (
		(surface === 'learning/team' || surface === 'learning/team-members') &&
		!teamId
	) {
		return NextResponse.json(
			{
				ok: false,
				endpoint: '/api/analytics',
				surface,
				error: {
					message: `${surface} requires teamId`,
					code: 'TEAM_REQUIRED',
				},
				fix: 'Pass teamId: a bulk coupon id or one of its bulk purchase ids.',
				next_actions: [
					{
						command: 'GET /api/analytics?surface=learning/teams',
						description: 'List team ids',
					},
				],
			},
			{ status: 400, headers: corsHeaders },
		)
	}
	if (!pat && surface === 'learning/team-members') {
		return learningTeamMembersResponse({
			isAdmin: Boolean(ability.can('manage', 'all')),
			actorId: (user as any)?.id ?? null,
			authMethod: deviceAuth.user ? 'device_token' : 'session',
			teamId: teamId!,
		})
	}
	const purchaseId = searchParams.get('purchaseId') ?? undefined
	const surveyId = searchParams.get('surveyId') ?? undefined
	const surveySlug = searchParams.get('surveySlug') ?? undefined
	const questionId = searchParams.get('questionId') ?? undefined
	const normalizedSearchParams = new URLSearchParams({
		surface,
		range,
		limit: String(limit),
		offset: String(offset),
	})
	for (const [name, value] of [
		['windows', windows?.join(',')],
		['from', from],
		['to', to],
		['productId', productId],
		['teamId', teamId],
		['purchaseId', purchaseId],
		['surveyId', surveyId],
		['surveySlug', surveySlug],
		['questionId', questionId],
	] as const) {
		if (value !== undefined) normalizedSearchParams.set(name, value)
	}

	if (!pat)
		await log.info('api.analytics.query', {
			userId: (user as any)?.id ?? null,
			email: (user as any)?.email ?? null,
			authMethod: deviceAuth.user ? 'device_token' : 'session',
			surface,
			range,
			limit,
			offset,
			productId,
			teamId,
			purchaseId,
			surveyId,
			surveySlug,
			questionId,
		})

	const result = pat
		? await pat.query(surface, normalizedSearchParams, windows)
		: await analytics.query(surface, {
				...(windows ? { windows } : {}),
				...(from !== undefined ? { from } : {}),
				...(to !== undefined ? { to } : {}),
				range: range as AnalyticsRange,
				limit,
				offset,
				productId,
				teamId,
				purchaseId,
				surveyId,
				surveySlug,
				questionId,
			})

	if (result instanceof Response) return result
	if (!result.ok) {
		await log.error('api.analytics.error', {
			userId: user?.id,
			surface,
			range,
			code: result.error.code,
			error: result.error.message,
		})

		return NextResponse.json(
			{
				ok: false,
				endpoint: '/api/analytics',
				surface,
				error: result.error,
				fix: result.fix,
				next_actions: buildContextualNextActions(surface, range, {
					limit,
					offset,
					productId,
				}),
			},
			{
				status: result.error.code.endsWith('_UNAVAILABLE')
					? 503
					: result.error.code.endsWith('_NOT_FOUND')
						? 404
						: 500,
				headers: corsHeaders,
			},
		)
	}

	let totalMatchingRows: number | undefined
	if (!pat && surface === 'purchases/recent') {
		const summaryResult = await analytics.query('summary', {
			range: range as AnalyticsRange,
			productId,
		})
		if (!summaryResult.ok) {
			return NextResponse.json(
				{
					ok: false,
					endpoint: '/api/analytics',
					surface,
					error: {
						code: 'PURCHASE_COUNT_UNAVAILABLE',
						message: 'Could not determine the exact matching purchase count.',
					},
					fix: summaryResult.fix,
				},
				{
					status: summaryResult.error.code.endsWith('_UNAVAILABLE') ? 503 : 500,
					headers: corsHeaders,
				},
			)
		}

		const summaryData = summaryResult.data as { purchaseCount?: unknown }
		if (typeof summaryData.purchaseCount !== 'number') {
			return NextResponse.json(
				{
					ok: false,
					endpoint: '/api/analytics',
					surface,
					error: {
						code: 'INVALID_PURCHASE_COUNT',
						message:
							'The revenue summary did not return a numeric purchaseCount.',
					},
				},
				{ status: 500, headers: corsHeaders },
			)
		}
		totalMatchingRows = summaryData.purchaseCount
	}

	const meta = getMeta(
		result.data,
		result.meta.queryTimeMs,
		result.meta.truncated,
		{
			limit,
			offset,
			surface,
			range,
			totalMatchingRows,
		},
	)
	const hrefForOffset = (pageOffset: number) => {
		const params = new URLSearchParams(normalizedSearchParams)
		params.set('offset', String(pageOffset))
		return `${requestUrl.origin}${requestUrl.pathname}?${params.toString()}`
	}

	return NextResponse.json(
		{
			ok: true,
			endpoint: '/api/analytics',
			surface,
			...(from !== undefined && to !== undefined
				? {
						window: {
							from: new Date(from).toISOString(),
							to: new Date(to).toISOString(),
							...(surface === 'revenue/promos'
								? { basis: 'purchase-created' }
								: {}),
							bounds: '[from,to)',
						},
					}
				: surface === 'newsletter/engaged-readers'
					? {}
					: { range }),
			offset,
			productId,
			description:
				pat?.description(surface) ?? catalogByName[surface].description,
			agent_instructions: pat?.instructions ?? ANALYTICS_AGENT_INSTRUCTIONS,
			schema: pat ? pat.schema(surface) : getRevenueSurfaceSchema(surface),
			data: result.data,
			meta,
			_links: {
				self: { href: hrefForOffset(offset) },
				...(meta.pagination?.nextOffset !== null &&
				meta.pagination?.nextOffset !== undefined
					? {
							next: {
								href: hrefForOffset(meta.pagination.nextOffset),
							},
						}
					: {}),
				...(meta.pagination?.previousOffset !== null &&
				meta.pagination?.previousOffset !== undefined
					? {
							previous: {
								href: hrefForOffset(meta.pagination.previousOffset),
							},
						}
					: {}),
			},
			next_actions: pat
				? [
						{
							command: 'GET /api/analytics',
							description: 'List permitted analytics reads',
						},
					]
				: buildContextualNextActions(surface, range, {
						limit,
						offset,
						nextOffset: meta.pagination?.nextOffset,
						productId,
					}),
		},
		{
			headers: pat
				? {
						...corsHeaders,
						'Cache-Control': 'private, no-store',
						Vary: 'Authorization',
					}
				: corsHeaders,
		},
	)
})
