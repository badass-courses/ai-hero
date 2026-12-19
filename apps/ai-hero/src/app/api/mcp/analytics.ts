import { Schema as S, SchemaGetter } from 'effect'
import { cartridge } from '@rat-stack/capability/compose'
import type { InputSchema, PlainSchema } from '@rat-stack/capability/define'
import { promoWindow } from '@/lib/analytics/promos'
import { query, type QueryOptions, type SurfaceName } from '@/lib/analytics'
import { reportingOffKitEnabled } from '@/lib/reporting-owned'
import { authoredAnswers, redactMediaUrls } from './survey-choices'
import { read, ReadError } from './reads'
import { countries } from './countries'
import { defaultRange, id, limit, productWindow, range } from './inputs'

const sanitize = (filter: (s: string) => string) =>
	S.String.pipe(
		S.decode({
			decode: SchemaGetter.transform(filter),
			encode: SchemaGetter.passthrough(),
		}),
	)
const period = S.Struct({ range })
const ranked = S.Struct({ ...period.fields, limit })
const recent = S.Literals(['24h', '7d', '30d', '90d']).pipe(defaultRange)
const traffic = S.Struct({
	range: S.Literals(['24h', '7d', '30d', '90d', '180d']).pipe(defaultRange),
})
const recentPeriod = S.Struct({ range: recent })
// YouTube's provider maps 24h to seven days. Only advertise exact windows.
const youtubePeriod = S.Struct({
	range: S.Literals(['7d', '30d', '90d']).pipe(defaultRange),
})
const n = S.Finite
const s = S.String
const date = s
// Strip untrusted query strings, email addresses and opaque identifiers from
// externally supplied GA and campaign dimensions.
const label = sanitize((value) =>
	/^[a-z0-9() ._:-]{1,96}$/i.test(value) &&
	!/\d{9}|[a-f0-9]{24}|aih_pat_/i.test(value)
		? value
		: '(other)',
)
const daily = S.Array(S.Struct({ date, revenue: n, count: n }))
const visits = S.Array(S.Struct({ date, sessions: n, users: n, pageviews: n }))
const views = S.Array(S.Struct({ date, views: n, watchMinutes: n }))
const breakdown = {
	sessions: n,
	users: n,
	sessionPercent: n,
	trafficSessionPercent: n,
}
const commerce = S.Struct({
	commerceRecords: n,
	paidPurchases: n,
	paidRevenue: n,
	accessGrants: n,
	accessGrantRevenue: n,
	freeUpgrades: n,
	syntheticPurchases: n,
})
const quality = S.Struct({ purchases: n, revenue: n, revenuePercent: n })
const promo = S.Struct({
	kind: label,
	recordCount: n,
	purchaseCount: n,
	gross: n,
	refunds: n,
	net: n,
})
const funnel = S.Struct({
	denominator: S.Struct({ basis: s, count: n }),
	rows: S.Array(
		S.Struct({
			id: s,
			kind: s,
			workshopId: S.NullOr(s),
			availability: S.Struct({
				status: S.Literals(['available', 'locked']),
				reason: S.optionalKey(S.Literals(['unpublished', 'scheduled'])),
			}),
			requiredLessons: n,
			started: n,
			completed: n,
		}),
	),
})
const activity = S.Struct({
	lessonsCompleted24h: n,
	lessonsCompleted7d: n,
	activeLearners7d: n,
	totalLessonCompletions: n,
})
const team = S.Struct({
	product: S.Struct({ id: s, name: s }),
	seats: S.Struct({ bought: n, redeemed: n, unredeemed: n }),
	members: S.Struct({ count: n, signedIn: n, neverSignedIn: n, active7d: n }),
	completion: S.Struct({ openRequiredLessons: n, averageShare: S.NullOr(n) }),
})
const campaigns = S.Struct({
	configured: S.Literal(true),
	totalBroadcasts: n,
	totalRecipients: n,
	totalRevenue: n,
	campaigns: S.Array(
		S.Struct({
			broadcastId: n,
			sentAt: S.NullOr(s),
			recipients: n,
			openRate: n,
			emailsOpened: S.optionalKey(n),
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
	| 'newsletter/engaged-readers'
	| 'funnel/evergreen'
>

// Both input and output are allowlists. Never return the engine envelope,
// provider error, URLs, respondent text, or newly added fields by default.
function report<
	const Name extends Aggregate,
	I extends InputSchema,
	O extends PlainSchema,
>(
	surface: Name,
	description: string,
	input: I,
	output: O,
	clean?: (value: O['Type']) => Promise<unknown>,
) {
	return read(
		'analytics',
		surface,
		description,
		input,
		output,
		async (options, reportMeta) => {
			// The owned reporting provider also reads transition samples with a
			// broader key. Only the aggregate client may contact Drovr here.
			if (
				surface.startsWith('attribution/email-campaigns') &&
				reportingOffKitEnabled()
			)
				throw new ReadError({ code: 'unavailable' })
			const result = await query(surface, options as QueryOptions)
			if (!result.ok)
				throw new ReadError({
					code: result.error.code.endsWith('_NOT_FOUND')
						? 'not_found'
						: 'unavailable',
				})
			if (result.meta) reportMeta(result.meta)
			if (!clean) return result.data
			return clean(S.decodeUnknownSync(output)(result.data))
		},
	)
}

const questions = S.Array(
	S.Struct({
		questionId: s,
		question: s,
		type: S.NullOr(s),
		responses: n,
		uniqueRespondents: n,
		answerDistribution: S.Array(S.Struct({ answer: s, count: n })),
	}),
)
const cleanQuestions = async (rows: typeof questions.Type) => {
	const allowed = await authoredAnswers(rows.map((r) => r.questionId))
	return rows.map((row) => ({
		...row,
		question: redactMediaUrls(row.question),
		answerDistribution: row.answerDistribution
			.filter((r) => allowed.get(row.questionId)?.has(r.answer))
			.map((r) => ({ ...r, answer: redactMediaUrls(r.answer) })),
	}))
}
async function choicesOnly<T extends { questionId: string; answer: string }>(
	rows: readonly T[],
) {
	const allowed = await authoredAnswers(rows.map((r) => r.questionId))
	return rows
		.filter((row) => allowed.get(row.questionId)?.has(row.answer))
		.map((row) => ({ ...row, answer: redactMediaUrls(row.answer) }))
}

export const summary = report(
	'summary',
	'Paid purchase count, total revenue and average order in USD.',
	productWindow,
	S.Struct({ totalRevenue: n, purchaseCount: n, avgOrderValue: n }),
)
export const analytics = cartridge([
	summary,
	report(
		'revenue/daily',
		'Daily paid purchases and USD revenue.',
		productWindow,
		daily,
	),
	report(
		'revenue/products',
		'Paid purchases and USD revenue by product.',
		productWindow,
		S.Array(S.Struct({ productId: s, productName: s, count: n, revenue: n })),
	),
	read(
		'analytics',
		'revenue/countries',
		'Paid purchases and USD revenue by country, including regional PPP counts and revenue.',
		productWindow,
		S.Array(
			S.Struct({
				country: s,
				count: n,
				revenue: n,
				pppCount: n,
				pppRevenue: n,
			}),
		),
		countries,
	),
	report(
		'revenue/promos',
		'Gross, refunds and net USD by promo kind and UTC day.',
		S.Struct({
			...productWindow.fields,
			from: S.optionalKey(s),
			to: S.optionalKey(s),
		}).check(
			S.makeFilter((value) => {
				try {
					promoWindow(value)
					return true
				} catch {
					return false
				}
			}),
		),
		S.Struct({
			currency: S.Literal('USD'),
			window: S.Struct({ from: S.NullOr(s), to: s }),
			byKind: S.Array(promo),
			daily: S.Array(S.Struct({ ...promo.fields, date })),
		}),
	),
	report(
		'traffic',
		'GA4 overview and device breakdowns.',
		traffic,
		S.Struct({
			sessions: n,
			totalUsers: n,
			newUsers: n,
			pageviews: n,
			avgSessionDuration: n,
			bounceRate: n,
			deviceCategories: S.Array(
				S.Struct({ ...breakdown, deviceCategory: label }),
			),
			operatingSystems: S.Array(
				S.Struct({ ...breakdown, operatingSystem: label }),
			),
			screenResolutions: S.Array(
				S.Struct({ ...breakdown, screenResolution: label }),
			),
		}),
	),
	report(
		'traffic/daily',
		'Daily GA4 sessions, users and pageviews.',
		traffic,
		visits,
	),
	report(
		'traffic/pages',
		'Top GA4 page paths and aggregate metrics.',
		S.Struct({ ...traffic.fields, limit }),
		S.Array(
			S.Struct({
				path: sanitize((path) =>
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
	report(
		'traffic/sources',
		'GA4 sessions by source and medium.',
		S.Struct({ ...traffic.fields, limit }),
		S.Array(S.Struct({ source: label, medium: label, sessions: n, users: n })),
	),
	report(
		'youtube',
		'Current YouTube channel totals.',
		S.Struct({}),
		S.Struct({ subscriberCount: n, viewCount: n, videoCount: n }),
	),
	report(
		'youtube/daily',
		'Daily YouTube views and watch minutes.',
		youtubePeriod,
		views,
	),
	report(
		'youtube/videos',
		'YouTube performance by video.',
		S.Struct({ ...youtubePeriod.fields, limit }),
		S.Array(
			S.Struct({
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
	report(
		'youtube/sources',
		'YouTube views and minutes by source.',
		youtubePeriod,
		S.Array(S.Struct({ source: label, views: n, watchMinutes: n })),
	),
	report(
		'correlation/traffic-revenue',
		'Daily GA4 traffic and USD revenue.',
		recentPeriod,
		S.Struct({ traffic: visits, revenue: daily }),
	),
	report(
		'correlation/youtube-revenue',
		'Daily YouTube, traffic and USD revenue.',
		youtubePeriod,
		S.Struct({ youtube: views, traffic: visits, revenue: daily }),
	),
	report(
		'surveys',
		'Aggregate survey totals.',
		period,
		S.Struct({
			totalSurveys: n,
			totalResponses: n,
			uniqueRespondents: n,
			avgResponsesPerSurvey: n,
		}),
	),
	report(
		'surveys/list',
		'Response counts by survey.',
		period,
		S.Array(
			S.Struct({
				surveyId: s,
				surveyTitle: s,
				surveySlug: s,
				responses: n,
				uniqueRespondents: n,
				questionCount: n,
			}),
		),
	),
	report(
		'surveys/daily',
		'Daily survey response counts.',
		period,
		S.Array(S.Struct({ date, responses: n })),
	),
	report(
		'surveys/questions',
		'Response counts per question. Only authored choices appear in answer buckets.',
		ranked,
		questions,
		cleanQuestions,
	),
	report(
		'correlation/survey-revenue',
		'Survey conversion and revenue. Only authored choices appear in answer buckets.',
		ranked,
		S.Struct({
			totalRespondents: n,
			respondentsWhoPurchased: n,
			overallConversionRate: n,
			totalRevenueFromRespondents: n,
			prePurchaseRespondents: n,
			postPurchaseRespondents: n,
			neverPurchasedRespondents: n,
			baselineConversionRate: n,
			byQuestion: S.Array(
				S.Struct({
					questionId: s,
					answer: s,
					respondents: n,
					purchasers: n,
					conversionRate: n,
					revenue: n,
					prePurchaseCount: n,
					postPurchaseCount: n,
				}),
			),
		}),
		async (row) => ({ ...row, byQuestion: await choicesOnly(row.byQuestion) }),
	),
	report(
		'correlation/survey-revenue/product',
		'Product survey conversion and paid revenue by authored choice.',
		S.Struct({
			...productWindow.fields,
			limit,
			surveyId: S.optionalKey(id),
			surveySlug: S.optionalKey(id),
			questionId: S.optionalKey(id),
		}),
		S.Struct({
			totalResponses: n,
			uniqueRespondents: n,
			respondentsWithUserId: n,
			paidPurchasers: n,
			paidRevenue: n,
			byAnswer: S.Array(
				S.Struct({
					surveyId: s,
					questionId: s,
					answer: s,
					responses: n,
					uniqueRespondents: n,
					paidPurchasers: n,
					paidRevenue: n,
					conversionRate: n,
				}),
			),
		}),
		async (row) => ({ ...row, byAnswer: await choicesOnly(row.byAnswer) }),
	),
	report(
		'attribution',
		'Shortlink attribution counts by type.',
		period,
		S.Array(S.Struct({ type: label, count: n })),
	),
	report(
		'attribution/shortlinks',
		'Shortlink click, signup and purchase totals.',
		period,
		S.Array(
			S.Struct({
				shortlinkId: s,
				slug: label,
				clicks: n,
				signups: n,
				purchases: n,
			}),
		),
	),
	report(
		'attribution/sources',
		'Revenue by marketing source, medium and campaign.',
		productWindow,
		S.Array(
			S.Struct({
				kind: label,
				source: S.NullOr(label),
				medium: S.NullOr(label),
				campaign: S.NullOr(label),
				revenue: n,
				count: n,
			}),
		),
	),
	report(
		'attribution/funnel',
		'Signup and purchase conversion funnel.',
		period,
		S.Struct({
			totalSignups: n,
			totalPurchases: n,
			attributedPurchases: n,
			conversionRate: n,
			attributionCoverage: n,
		}),
	),
	report(
		'attribution/content',
		'Purchaser counts by content resource.',
		ranked,
		S.Array(S.Struct({ resourceId: s, purchaserCount: n })),
	),
	report(
		'attribution/coverage',
		'Revenue attribution coverage, signals and quality.',
		productWindow,
		S.Struct({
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
			signals: S.Struct({
				shortlink: n,
				utm: n,
				paidClickId: n,
				gaClientId: n,
				selfReportedSource: n,
				recoveredFromShortlinkAttributionTable: n,
				internalFreeUpgrade: n,
			}),
			quality: S.Struct({
				strong: quality,
				medium: quality,
				weak: quality,
				unknown: quality,
			}),
		}),
	),
	report(
		'attribution/commerce-lanes',
		'Paid conversions, grants and synthetic totals.',
		productWindow,
		commerce,
	),
	report(
		'attribution/email-campaigns',
		'Kit campaign aggregates when Kit reporting is enabled. Use Drovr engagement for current sends.',
		ranked,
		campaigns,
	),
	report(
		'attribution/email-campaigns/strict',
		'Strict Kit campaign attribution when Kit reporting is enabled.',
		S.Struct({ ...productWindow.fields, limit }),
		campaigns,
	),
	report(
		'attribution/checkout-survey-fallback',
		'Unattributed purchase totals and survey recovery by confidence.',
		productWindow,
		S.Struct({
			totalDarkPurchases: n,
			totalDarkRevenue: n,
			exactPurchaseLinkedPurchases: n,
			exactPurchaseLinkedRevenue: n,
			userLinkedPurchases: n,
			userLinkedRevenue: n,
		}),
	),
	report(
		'value-paths/summary',
		'Value path participation, answer, intent and terminal counts.',
		period,
		S.Struct({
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
			answerOptions: S.Array(
				S.Struct({ step: label, optionValue: label, count: n }),
			),
			answerSteps: S.Array(S.Struct({ step: label, count: n })),
			terminalSteps: S.Array(S.Struct({ emailResourceId: id, count: n })),
		}),
	),
	report(
		'learning/progress',
		'Current learner roster, progress funnel and activity by product.',
		S.Struct({ productId: id }),
		S.Struct({
			asOf: s,
			roster: S.Struct({
				learners: n,
				bySource: S.Struct({ purchased: n, teamSeat: n }),
				signedIn: n,
				neverSignedIn: n,
				removed: S.Struct({ refunded: n, transferredAway: n }),
				teamSeatsUnredeemed: n,
			}),
			funnel,
			activity,
		}),
	),
	report(
		'learning/teams',
		'Team seat and completion counts without member identities or redeemable coupon ids.',
		S.Struct({ productId: S.optionalKey(id) }),
		S.Struct({ asOf: s, teams: S.Array(team) }),
	),
] as const)
