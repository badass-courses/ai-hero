import { analytics } from './analytics'
import { cms } from './cms'
import { action, cartridge, composeCartridges } from './composition'
import { drovr } from './drovr'
import { id, productWindow } from './inputs'

const local = cartridge({
	product_revenue: action(
		'privileged-content-read',
		'Product metadata and paid USD totals for one product and window.',
		productWindow.extend({ productId: id }),
		async ({ productId, range }, read) => {
			const product = await read('cms__products', { productId })
			const revenue = await read('analytics__revenue_summary', {
				productId,
				range,
			})
			return { product, range, revenue }
		},
		['cms__products', 'analytics__revenue_summary'],
	),
})

export const mounts = {
	analytics: analytics.pick({
		revenue_summary: 'summary',
		revenue_daily: 'revenue_daily',
		revenue_products: 'revenue_products',
		revenue_countries: 'revenue_countries',
		revenue_promos: 'revenue_promos',
		traffic: 'traffic',
		traffic_daily: 'traffic_daily',
		traffic_pages: 'traffic_pages',
		traffic_sources: 'traffic_sources',
		youtube: 'youtube',
		youtube_daily: 'youtube_daily',
		youtube_videos: 'youtube_videos',
		youtube_sources: 'youtube_sources',
		traffic_revenue: 'traffic_revenue',
		youtube_revenue: 'youtube_revenue',
		surveys: 'surveys',
		surveys_list: 'surveys_list',
		surveys_daily: 'surveys_daily',
		surveys_questions: 'surveys_questions',
		survey_revenue: 'survey_revenue',
		survey_product_revenue: 'survey_product_revenue',
		attribution: 'attribution',
		attribution_shortlinks: 'attribution_shortlinks',
		attribution_sources: 'attribution_sources',
		attribution_funnel: 'attribution_funnel',
		attribution_content: 'attribution_content',
		attribution_coverage: 'attribution_coverage',
		commerce_lanes: 'commerce_lanes',
		email_campaigns: 'email_campaigns',
		email_campaigns_strict: 'email_campaigns_strict',
		checkout_survey_fallback: 'checkout_survey_fallback',
		value_paths_summary: 'value_paths_summary',
		learning_progress: 'learning_progress',
		learning_teams: 'learning_teams',
		learning_team: 'learning_team',
	}),
	cms: cms.pick({
		posts: 'posts',
		lessons: 'lessons',
		workshops: 'workshops',
		products: 'products',
		surveys: 'surveys',
		search: 'search',
	}),
	drovr: drovr.pick({
		audience_total: 'audience_total',
		engaged_readers: 'engaged_readers',
		broadcast_engagement: 'broadcast_engagement',
		signup_counts: 'signup_counts',
		journey_funnel: 'journey_funnel',
		newsletter_signups: 'newsletter_signups',
	}),
	local: local.pick({ product_revenue: 'product_revenue' }),
}

export const plan = composeCartridges(mounts)
