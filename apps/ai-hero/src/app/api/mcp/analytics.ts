import { z } from 'zod'
import { query, type QueryOptions, type SurfaceName } from '@/lib/analytics'
import { reportingOffKitEnabled } from '@/lib/reporting-owned'
import { authoredAnswers, redactMediaUrls } from './survey-choices'
import { action, cartridge, ReadError } from './composition'
import { countries } from './countries'
import { id, limit, productWindow, range } from './inputs'

const tier = 'aggregate-read'
const period = z.strictObject({ range })
const ranked = period.extend({ limit })
const recent = z.enum(['24h', '7d', '30d', '90d']).default('30d')
const traffic = z.strictObject({
	range: z.enum(['24h', '7d', '30d', '90d', '180d']).default('30d'),
})
const recentPeriod = z.strictObject({ range: recent })
// YouTube's provider maps 24h to seven days. Only advertise exact windows.
const youtubePeriod = z.strictObject({
	range: z.enum(['7d', '30d', '90d']).default('30d'),
})
const n = z.number()
const s = z.string()
const date = s
// Strip untrusted query strings, email addresses and opaque identifiers from
// externally supplied GA and campaign dimensions.
const label = s.transform((value) =>
	/^[a-z0-9() ._:-]{1,96}$/i.test(value) &&
	!/\d{9}|[a-f0-9]{24}|aih_pat_/i.test(value)
		? value
		: '(other)',
)
const daily = z.array(z.object({ date, revenue: n, count: n }))
const visits = z.array(z.object({ date, sessions: n, users: n, pageviews: n }))
const views = z.array(z.object({ date, views: n, watchMinutes: n }))
const breakdown = {
	sessions: n,
	users: n,
	sessionPercent: n,
	trafficSessionPercent: n,
}
const commerce = z.object({
	commerceRecords: n,
	paidPurchases: n,
	paidRevenue: n,
	accessGrants: n,
	accessGrantRevenue: n,
	freeUpgrades: n,
	syntheticPurchases: n,
})
const quality = z.object({ purchases: n, revenue: n, revenuePercent: n })
const promo = z.object({
	kind: label,
	recordCount: n,
	purchaseCount: n,
	gross: n,
	refunds: n,
	net: n,
})
const funnel = z.object({
	denominator: z.object({ basis: s, count: n }),
	rows: z.array(
		z.object({
			id: s,
			kind: s,
			workshopId: s.nullable(),
			availability: z.object({
				status: z.enum(['available', 'locked']),
				reason: z.enum(['unpublished', 'scheduled']).optional(),
			}),
			requiredLessons: n,
			started: n,
			completed: n,
		}),
	),
})
const activity = z.object({
	lessonsCompleted24h: n,
	lessonsCompleted7d: n,
	activeLearners7d: n,
	totalLessonCompletions: n,
})
const team = z.object({
	product: z.object({ id: s, name: s }),
	seats: z.object({ bought: n, redeemed: n, unredeemed: n }),
	members: z.object({ count: n, signedIn: n, neverSignedIn: n, active7d: n }),
	completion: z.object({ openRequiredLessons: n, averageShare: n.nullable() }),
})
const campaigns = z.object({
	configured: z.literal(true),
	totalBroadcasts: n,
	totalRecipients: n,
	totalRevenue: n,
	campaigns: z.array(
		z.object({
			broadcastId: n,
			sentAt: s.nullable(),
			recipients: n,
			openRate: n,
			emailsOpened: n.optional(),
			clickRate: n,
			totalClicks: n,
			unsubscribes: n,
			totalSignups: n,
			totalPurchases: n,
			totalRevenue: n,
			clickToPurchaseRate: n,
		}),
	),
})

type Aggregate = Exclude<
	SurfaceName,
	| 'purchases/recent'
	| 'surveys/responses'
	| 'attribution/checkout-receipt'
	| 'learning/team'
	| 'learning/team-members'
	| 'newsletter/signups'
	| 'funnel/evergreen'
>

// Both input and output are allowlists. Never return the engine envelope,
// provider error, URLs, respondent text, or newly added fields by default.
function report(
	surface: Aggregate,
	description: string,
	input: z.ZodObject,
	output: z.ZodType,
) {
	return action(tier, description, input, async (options) => {
		// The owned reporting provider also reads transition samples with a
		// broader key. Only the aggregate client may contact Drovr here.
		if (
			surface.startsWith('attribution/email-campaigns') &&
			reportingOffKitEnabled()
		)
			throw new ReadError('unavailable')
		const result = await query(surface, options as QueryOptions)
		if (!result.ok) throw new ReadError('unavailable')
		return output.parseAsync(result.data)
	})
}

const questions = z
	.array(
		z.object({
			questionId: s,
			question: s,
			type: s.nullable(),
			responses: n,
			uniqueRespondents: n,
			answerDistribution: z.array(z.object({ answer: s, count: n })),
		}),
	)
	.transform(async (rows) => {
		const allowed = await authoredAnswers(rows.map((r) => r.questionId))
		return rows.map((row) => ({
			...row,
			question: redactMediaUrls(row.question),
			answerDistribution: row.answerDistribution
				.filter((r) => allowed.get(row.questionId)?.has(r.answer))
				.map((r) => ({ ...r, answer: redactMediaUrls(r.answer) })),
		}))
	})
async function choicesOnly<T extends { questionId: string; answer: string }>(
	rows: T[],
) {
	const allowed = await authoredAnswers(rows.map((r) => r.questionId))
	return rows
		.filter((row) => allowed.get(row.questionId)?.has(row.answer))
		.map((row) => ({ ...row, answer: redactMediaUrls(row.answer) }))
}

export const analytics = cartridge({
	summary: report(
		'summary',
		'Paid purchase count, total revenue and average order in USD.',
		productWindow,
		z.object({ totalRevenue: n, purchaseCount: n, avgOrderValue: n }),
	),
	revenue_daily: report(
		'revenue/daily',
		'Daily paid purchases and USD revenue.',
		productWindow,
		daily,
	),
	revenue_products: report(
		'revenue/products',
		'Paid purchases and USD revenue by product.',
		productWindow,
		z.array(z.object({ productId: s, productName: s, count: n, revenue: n })),
	),
	revenue_countries: action(
		tier,
		'Paid purchases and USD revenue by country, including regional PPP counts and revenue.',
		productWindow,
		countries,
	),
	revenue_promos: report(
		'revenue/promos',
		'Gross, refunds and net USD by promo kind and UTC day.',
		recentPeriod.extend({ productId: id.optional() }),
		z.object({
			currency: z.literal('USD'),
			window: z.object({ from: s.nullable(), to: s }),
			byKind: z.array(promo),
			daily: z.array(promo.extend({ date })),
		}),
	),
	traffic: report(
		'traffic',
		'GA4 overview and device breakdowns.',
		traffic,
		z.object({
			sessions: n,
			totalUsers: n,
			newUsers: n,
			pageviews: n,
			avgSessionDuration: n,
			bounceRate: n,
			deviceCategories: z.array(
				z.object({ ...breakdown, deviceCategory: label }),
			),
			operatingSystems: z.array(
				z.object({ ...breakdown, operatingSystem: label }),
			),
			screenResolutions: z.array(
				z.object({ ...breakdown, screenResolution: label }),
			),
		}),
	),
	traffic_daily: report(
		'traffic/daily',
		'Daily GA4 sessions, users and pageviews.',
		traffic,
		visits,
	),
	traffic_pages: report(
		'traffic/pages',
		'Top GA4 page paths and aggregate metrics.',
		traffic.extend({ limit }),
		z.array(
			z.object({
				path: s.transform((path) =>
					/^\/[a-z0-9/_~-]*$/i.test(path) &&
					!/\d{9}|[a-f0-9]{24}|aih_pat_|\/(?:auth|team-invoice|invoices|transfer|confirm|unsubscribe|oauth|api)\/|\/(?:verify-login|login\/verify|thanks\/redeem|confirm)(?:\/|$)/i.test(
						path,
					)
						? path
						: '(other)',
				),
				pageviews: n,
				users: n,
				avgDuration: n,
			}),
		),
	),
	traffic_sources: report(
		'traffic/sources',
		'GA4 sessions by source and medium.',
		traffic.extend({ limit }),
		z.array(z.object({ source: label, medium: label, sessions: n, users: n })),
	),
	youtube: report(
		'youtube',
		'Current YouTube channel totals.',
		z.strictObject({}),
		z.object({ subscriberCount: n, viewCount: n, videoCount: n }),
	),
	youtube_daily: report(
		'youtube/daily',
		'Daily YouTube views and watch minutes.',
		youtubePeriod,
		views,
	),
	youtube_videos: report(
		'youtube/videos',
		'YouTube performance by video.',
		youtubePeriod.extend({ limit }),
		z.array(
			z.object({
				videoId: s,
				views: n,
				estimatedMinutesWatched: n,
				averageViewDuration: n,
				subscribersGained: n,
				likes: n,
				comments: n,
			}),
		),
	),
	youtube_sources: report(
		'youtube/sources',
		'YouTube views and minutes by source.',
		youtubePeriod,
		z.array(z.object({ source: label, views: n, watchMinutes: n })),
	),
	traffic_revenue: report(
		'correlation/traffic-revenue',
		'Daily GA4 traffic and USD revenue.',
		recentPeriod,
		z.object({ traffic: visits, revenue: daily }),
	),
	youtube_revenue: report(
		'correlation/youtube-revenue',
		'Daily YouTube, traffic and USD revenue.',
		youtubePeriod,
		z.object({ youtube: views, traffic: visits, revenue: daily }),
	),
	surveys: report(
		'surveys',
		'Aggregate survey totals.',
		period,
		z.object({
			totalSurveys: n,
			totalResponses: n,
			uniqueRespondents: n,
			avgResponsesPerSurvey: n,
		}),
	),
	surveys_list: report(
		'surveys/list',
		'Response counts by survey.',
		period,
		z.array(
			z.object({
				surveyId: s,
				surveyTitle: s,
				surveySlug: s,
				responses: n,
				uniqueRespondents: n,
				questionCount: n,
			}),
		),
	),
	surveys_daily: report(
		'surveys/daily',
		'Daily survey response counts.',
		period,
		z.array(z.object({ date, responses: n })),
	),
	surveys_questions: report(
		'surveys/questions',
		'Response counts per question. Only authored choices appear in answer buckets.',
		ranked,
		questions,
	),
	survey_revenue: report(
		'correlation/survey-revenue',
		'Survey conversion and revenue. Only authored choices appear in answer buckets.',
		ranked,
		z.object({
			totalRespondents: n,
			respondentsWhoPurchased: n,
			overallConversionRate: n,
			totalRevenueFromRespondents: n,
			prePurchaseRespondents: n,
			postPurchaseRespondents: n,
			neverPurchasedRespondents: n,
			baselineConversionRate: n,
			byQuestion: z
				.array(
					z.object({
						questionId: s,
						answer: s,
						respondents: n,
						purchasers: n,
						conversionRate: n,
						revenue: n,
						prePurchaseCount: n,
						postPurchaseCount: n,
					}),
				)
				.transform(choicesOnly),
		}),
	),
	survey_product_revenue: report(
		'correlation/survey-revenue/product',
		'Product survey conversion and paid revenue by authored choice.',
		productWindow.extend({
			limit,
			surveyId: id.optional(),
			surveySlug: id.optional(),
			questionId: id.optional(),
		}),
		z.object({
			totalResponses: n,
			uniqueRespondents: n,
			respondentsWithUserId: n,
			paidPurchasers: n,
			paidRevenue: n,
			byAnswer: z
				.array(
					z.object({
						surveyId: s,
						questionId: s,
						answer: s,
						responses: n,
						uniqueRespondents: n,
						paidPurchasers: n,
						paidRevenue: n,
						conversionRate: n,
					}),
				)
				.transform(choicesOnly),
		}),
	),
	attribution: report(
		'attribution',
		'Shortlink attribution counts by type.',
		period,
		z.array(z.object({ type: label, count: n })),
	),
	attribution_shortlinks: report(
		'attribution/shortlinks',
		'Shortlink click, signup and purchase totals.',
		period,
		z.array(
			z.object({
				shortlinkId: s,
				slug: label,
				clicks: n,
				signups: n,
				purchases: n,
			}),
		),
	),
	attribution_sources: report(
		'attribution/sources',
		'Revenue by marketing source, medium and campaign.',
		productWindow,
		z.array(
			z.object({
				kind: label,
				source: label.nullable(),
				medium: label.nullable(),
				campaign: label.nullable(),
				revenue: n,
				count: n,
			}),
		),
	),
	attribution_funnel: report(
		'attribution/funnel',
		'Signup and purchase conversion funnel.',
		period,
		z.object({
			totalSignups: n,
			totalPurchases: n,
			attributedPurchases: n,
			conversionRate: n,
			attributionCoverage: n,
		}),
	),
	attribution_content: report(
		'attribution/content',
		'Purchaser counts by content resource.',
		ranked,
		z.array(z.object({ resourceId: s, purchaserCount: n })),
	),
	attribution_coverage: report(
		'attribution/coverage',
		'Revenue attribution coverage, signals and quality.',
		productWindow,
		z.object({
			totalRevenue: n,
			attributedRevenue: n,
			unattributedRevenue: n,
			attributionRate: n,
			totalPurchases: n,
			paidPurchases: n,
			purchaseFieldAttributedPurchases: n,
			purchaseFieldAttributedRevenue: n,
			recoveredFromShortlinkAttributionTablePurchases: n,
			recoveredFromShortlinkAttributionTableRevenue: n,
			commerce,
			signals: z.object({
				shortlink: n,
				utm: n,
				paidClickId: n,
				gaClientId: n,
				selfReportedSource: n,
				recoveredFromShortlinkAttributionTable: n,
				internalFreeUpgrade: n,
			}),
			quality: z.object({
				strong: quality,
				medium: quality,
				weak: quality,
				unknown: quality,
			}),
		}),
	),
	commerce_lanes: report(
		'attribution/commerce-lanes',
		'Paid conversions, grants and synthetic totals.',
		productWindow,
		commerce,
	),
	email_campaigns: report(
		'attribution/email-campaigns',
		'Kit campaign aggregates when Kit reporting is enabled. Use Drovr engagement for current sends.',
		ranked,
		campaigns,
	),
	email_campaigns_strict: report(
		'attribution/email-campaigns/strict',
		'Strict Kit campaign attribution when Kit reporting is enabled.',
		productWindow.extend({ limit }),
		campaigns,
	),
	checkout_survey_fallback: report(
		'attribution/checkout-survey-fallback',
		'Unattributed purchase totals and survey recovery by confidence.',
		productWindow,
		z.object({
			totalDarkPurchases: n,
			totalDarkRevenue: n,
			exactPurchaseLinkedPurchases: n,
			exactPurchaseLinkedRevenue: n,
			userLinkedPurchases: n,
			userLinkedRevenue: n,
		}),
	),
	value_paths_summary: report(
		'value-paths/summary',
		'Value path participation, answer, intent and terminal counts.',
		period,
		z.object({
			contacts: n,
			events: n,
			intents: n,
			completedIntents: n,
			pendingIntents: n,
			blockedIntents: n,
			answerEvents: n,
			dripEvents: n,
			enteredEvents: n,
			participantsWithAnswerClicks: n,
			participantsWithNoAnswerClicks: n,
			terminalParticipants: n,
			answerOptions: z.array(
				z.object({ step: label, optionValue: label, count: n }),
			),
			answerSteps: z.array(z.object({ step: label, count: n })),
			terminalSteps: z.array(z.object({ emailResourceId: id, count: n })),
		}),
	),
	learning_progress: report(
		'learning/progress',
		'Current learner roster, progress funnel and activity by product.',
		z.strictObject({ productId: id }),
		z.object({
			asOf: s,
			roster: z.object({
				learners: n,
				bySource: z.object({ purchased: n, teamSeat: n }),
				signedIn: n,
				neverSignedIn: n,
				removed: z.object({ refunded: n, transferredAway: n }),
				teamSeatsUnredeemed: n,
			}),
			funnel,
			activity,
		}),
	),
	learning_teams: report(
		'learning/teams',
		'Team seat and completion counts without member identities or redeemable coupon ids.',
		z.strictObject({ productId: id.optional() }),
		z.object({ asOf: s, teams: z.array(team) }),
	),
})
