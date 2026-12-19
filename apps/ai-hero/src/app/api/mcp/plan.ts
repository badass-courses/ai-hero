import { cartridge, composeCartridges } from '@rat-stack/capability/compose'
import { implement } from '@rat-stack/capability/define'
import { Context, Effect, Layer, Schema as S } from 'effect'
import { analytics, summary } from './analytics'
import { cms, productRead } from './cms'
import { drovr } from './drovr'
import { id, productWindow } from './inputs'
import { contract, ReadError, surfaces, type Domain } from './reads'

// The join receives two guarded ports. Each source decodes its own input and
// invokes its original implementation with the same caller and CurrentSurface.
const productPort = (productId: string) =>
	S.decodeUnknownEffect(productRead.contract.input)({ productId }).pipe(
		Effect.flatMap(productRead.handler),
	)
const revenuePort = (input: typeof productWindow.Type) =>
	S.decodeUnknownEffect(summary.contract.input)(input).pipe(
		Effect.flatMap(summary.handler),
	)
class Products extends Context.Service<Products, typeof productPort>()(
	'aihero/Products',
) {}
class Revenue extends Context.Service<Revenue, typeof revenuePort>()(
	'aihero/Revenue',
) {}
export const ports = Layer.merge(
	Layer.succeed(Products, productPort),
	Layer.succeed(Revenue, revenuePort),
)

const join = contract(
	'local',
	'product_revenue',
	'Product metadata and paid USD totals for one product and window.',
	S.Struct({ ...productWindow.fields, productId: id }),
	S.Struct({
		product: productRead.contract.output.fields.data,
		range: S.String,
		revenue: summary.contract.output.fields.data,
	}),
)
const local = cartridge([
	implement(join, ({ productId, range }) =>
		Effect.gen(function* () {
			const products = yield* Products
			const revenue = yield* Revenue
			const product = yield* products(productId)
			const totals = yield* revenue({ productId, range })
			return { data: { product: product.data, range, revenue: totals.data } }
		}).pipe(
			Effect.mapError((error) =>
				error instanceof ReadError
					? error
					: new ReadError({ code: 'unavailable' }),
			),
		),
	),
])

// Keep paths and tool names in lockstep. Only explicitly picked owner actions
// become addressable. Object.fromEntries loses the literal keys and values.
function routes<const Actions extends Record<string, string>>(
	domain: Domain,
	actions: Actions,
) {
	return Object.fromEntries(
		Object.entries(actions).map(([leaf, action]) => [
			leaf,
			{ action, httpPath: `/api/capabilities/${domain}__${leaf}` },
		]),
	) as {
		[Leaf in keyof Actions]: {
			action: Actions[Leaf]
			httpPath: `/api/capabilities/${string}`
		}
	}
}

export const mounts = {
	analytics: analytics.pick(
		routes('analytics', {
			revenue_summary: 'summary',
			revenue_daily: 'revenue/daily',
			revenue_products: 'revenue/products',
			revenue_countries: 'revenue/countries',
			revenue_promos: 'revenue/promos',
			traffic: 'traffic',
			traffic_daily: 'traffic/daily',
			traffic_pages: 'traffic/pages',
			traffic_sources: 'traffic/sources',
			youtube: 'youtube',
			youtube_daily: 'youtube/daily',
			youtube_videos: 'youtube/videos',
			youtube_sources: 'youtube/sources',
			traffic_revenue: 'correlation/traffic-revenue',
			youtube_revenue: 'correlation/youtube-revenue',
			surveys: 'surveys',
			surveys_list: 'surveys/list',
			surveys_daily: 'surveys/daily',
			surveys_questions: 'surveys/questions',
			survey_revenue: 'correlation/survey-revenue',
			survey_product_revenue: 'correlation/survey-revenue/product',
			attribution: 'attribution',
			attribution_shortlinks: 'attribution/shortlinks',
			attribution_sources: 'attribution/sources',
			attribution_funnel: 'attribution/funnel',
			attribution_content: 'attribution/content',
			attribution_coverage: 'attribution/coverage',
			commerce_lanes: 'attribution/commerce-lanes',
			email_campaigns: 'attribution/email-campaigns',
			email_campaigns_strict: 'attribution/email-campaigns/strict',
			checkout_survey_fallback: 'attribution/checkout-survey-fallback',
			value_paths_summary: 'value-paths/summary',
			learning_progress: 'learning/progress',
			learning_teams: 'learning/teams',
		}),
		surfaces,
	),
	cms: cms.pick(
		routes('cms', {
			posts: 'posts',
			lessons: 'lessons',
			workshops: 'workshops',
			products: 'products',
			surveys: 'surveys',
			search_content: 'search',
		}),
		surfaces,
	),
	drovr: drovr.pick(
		routes('drovr', {
			audience_total: 'audience_total',
			engaged_readers: 'engaged_readers',
			broadcast_engagement: 'broadcast_engagement',
			signup_counts: 'signup_counts',
			journey_funnel: 'journey_funnel',
			newsletter_signups: 'newsletter_signups',
			newsletter_engaged_readers: 'newsletter_engaged_readers',
		}),
		surfaces,
	),
	local: local.pick(
		routes('local', { product_revenue: 'product_revenue' }),
		surfaces,
	),
}

// Removal must also retire joins. Match the actual source, including the
// selected leaf, so replacing a port by a same-named action cannot keep it.
export function select<
	const Slots extends Parameters<typeof composeCartridges>[0],
>(slots: Slots) {
	const selected = { ...slots }
	const hasSource = (
		slot: string,
		leaf: string,
		source: typeof summary | typeof productRead,
	) => {
		const owner = slots[slot]
		const pick = owner?.picks[leaf]
		return (
			owner?.capabilities.some((cap) => cap === source) &&
			owner.surfaces.includes('mcp') &&
			owner.surfaces.includes('http') &&
			pick &&
			typeof pick === 'object' &&
			'action' in pick &&
			pick.action === source.contract.name
		)
	}
	if (
		!hasSource('analytics', 'revenue_summary', summary) ||
		!hasSource('cms', 'products', productRead)
	)
		Reflect.deleteProperty(selected, 'local')
	return composeCartridges(selected)
}
export const plan = select(mounts)
