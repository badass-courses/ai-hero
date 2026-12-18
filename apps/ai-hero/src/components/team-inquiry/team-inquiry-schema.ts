import { z } from 'zod'

import { countries } from './countries'

export const CRASH_COURSE_TEAM_INVOICE_SOURCE =
	'ai-coding-crash-course-team-invoice'
export const MIN_TEAM_INVOICE_SEATS = 2
export const MAX_TEAM_INVOICE_SEATS = 1000
export const TEAM_INVOICE_SEATS_ERROR =
	'Enter a whole number of seats from 2 to 1,000.'
export const teamInvoiceSeatsSchema = z
	.int()
	.min(MIN_TEAM_INVOICE_SEATS)
	.max(MAX_TEAM_INVOICE_SEATS)

const country = z
	.string()
	.trim()
	.toUpperCase()
	.refine((value) => Object.hasOwn(countries, value), 'Choose a country.')
const shortText = z
	.string()
	.trim()
	.min(1)
	.max(160)
	.regex(/^[^\r\n]+$/)
const product = z.enum([
	'ai_coding_crash_course',
	'software_factories',
	'ai_coding_completed_cohort',
	'bundle_cc_plus_sf',
	'unsure',
])
export type InquiryProduct = z.infer<typeof product>

const seats = z.object({
	inquiryIntent: z.literal('self_paced_seats'),
	requestKind: z.enum(['quote', 'invoice', 'question']),
	products: z.array(product).min(1, 'Choose at least one course.').max(5),
	learnerSeats: z.int().min(1).max(10000),
	reportingNeed: z
		.enum(['none', 'web_dashboard', 'weekly_csv'])
		.default('web_dashboard'),
	paymentPreference: z
		.enum(['card', 'invoice_due_on_receipt', 'invoice_net_30', 'po_required'])
		.optional(),
})

const license = z.object({
	inquiryIntent: z.literal('org_license'),
	seatTier: z.enum(['100', '250', '500', '500_plus']),
	estimatedSeats: z.int().positive().optional(),
	targetTimeline: z.enum([
		'this_month',
		'1_to_3_months',
		'quarter_plus',
		'exploring',
	]),
	reportingNeed: z.enum([
		'web_dashboard',
		'weekly_csv',
		'data_lake_or_api',
		'not_needed',
	]),
	curriculumInputInterest: z.boolean(),
	procurementRequirements: z
		.array(z.enum(['po', 'vendor_portal', 'security_review', 'msa_or_nda']))
		.max(4)
		.optional(),
})

const partner = z
	.object({
		inquiryIntent: z.literal('partner_live_training'),
		companyCountryIso: country,
		deliveryLocation: z.enum(['same_as_company', 'remote', 'other_country']),
		deliveryCountryIso: country.optional(),
		learnerCountBand: z.enum(['1-9', '10-25', '26-50', '51-100', '101+']),
		deliveryFormat: z.enum(['onsite', 'remote', 'either']),
		topics: z
			.array(
				z.enum([
					'ai_coding_workflow',
					'software_factories',
					'evals_and_specs',
					'llm_fundamentals',
					'other',
				]),
			)
			.min(1, 'Choose at least one topic.')
			.max(5),
		targetTimeline: z.enum([
			'this_month',
			'1_to_3_months',
			'later',
			'not_sure',
		]),
		partnerPreference: z.enum([
			'no_preference',
			'inovex',
			'this_dot_labs',
			'other',
		]),
		partnerPreferenceName: shortText.optional(),
		openToSelfPacedSeats: z.boolean(),
	})
	.refine(
		(p) => p.deliveryLocation !== 'other_country' || !!p.deliveryCountryIso,
		{
			path: ['deliveryCountryIso'],
			message: 'Choose the country where training will take place.',
		},
	)

const speaking = z
	.object({
		inquiryIntent: z.literal('bespoke_matt_or_speaking'),
		engagementKind: z.enum([
			'public_conference',
			'corporate_internal_talk',
			'advisory_or_curriculum_partner',
			'podcast_or_media',
		]),
		eventDate: z.union([z.iso.date(), z.literal('flexible')]),
		eventDateEnd: z.iso.date().optional(),
		format: z.enum(['in_person', 'remote']),
		travelAndLodgingCovered: z.enum(['yes', 'no', 'negotiable']).optional(),
		eventCountryIso: country.optional(),
		eventCity: shortText.optional(),
		expectedAudienceSize: z.enum([
			'under_100',
			'100_to_300',
			'300_to_799',
			'800_plus',
		]),
		publicVideoPublished: z.boolean(),
		budgetBand: z.enum([
			'unpaid',
			'travel_and_expenses_only',
			'under_25k',
			'25k_to_50k',
			'50k_to_75k',
			'75k_plus',
		]),
		eventOrOrgUrl: z.httpUrl().max(2048).optional(),
	})
	.refine((p) => p.format !== 'in_person' || !!p.eventCountryIso, {
		path: ['eventCountryIso'],
		message: 'Choose the event country.',
	})
	.refine(
		(p) =>
			!p.eventDateEnd ||
			(p.eventDate !== 'flexible' && p.eventDateEnd >= p.eventDate),
		{
			path: ['eventDateEnd'],
			message: 'Choose an end date on or after the start date.',
		},
	)

export const inquiryPayloadSchema = z.discriminatedUnion('inquiryIntent', [
	seats,
	license,
	partner,
	speaking,
])
export type InquiryPayload = z.infer<typeof inquiryPayloadSchema>
export type InquiryIntent = InquiryPayload['inquiryIntent']

const derived = z.object({
	cartridgeLaneHint: z.enum([
		'team_sales_self_paced',
		'enterprise_org_license',
		'lane_2_partner_offload',
		'lane_1_or_2_or_4_triage',
	]),
	partnerRouteHint: z
		.enum([
			'inovex_exclusive_3_2',
			'inovex_territory_4_4',
			'review_4_4_client_preference',
			'this_dot_labs',
		])
		.optional(),
	authorityHint: z
		.enum([
			'desk_small_deal_le_5',
			'switchboard_gt_5',
			'joel_enterprise_or_talent',
		])
		.optional(),
	countryResolution: z
		.object({ companyCountryIso: country, deliveryCountryIso: country })
		.optional(),
})

export const inboundInquiryV1Schema = z.object({
	schemaVersion: z.literal('2026-12-18.v1'),
	submittedAt: z.iso.datetime(),
	sourcePage: z
		.string()
		.max(512)
		.regex(/^\/[a-zA-Z0-9_/-]*$/),
	contact: z.object({
		name: shortText,
		email: z.email().max(254),
		companyName: shortText,
		roleTitle: shortText.optional(),
	}),
	payload: inquiryPayloadSchema,
	message: z.string().trim().max(5000).optional(),
	derived: derived.optional(),
})
export type InboundInquiryV1 = z.infer<typeof inboundInquiryV1Schema>

// The server owns the timestamp, version and routing hints.
export const teamInquirySchema = inboundInquiryV1Schema
	.pick({ contact: true, payload: true, message: true })
	.extend({
		context: z.object({
			url: inboundInquiryV1Schema.shape.sourcePage,
			source: shortText.optional(),
		}),
		website: z.string().max(0),
		timestamp: z.iso.datetime(),
	})
export type TeamInquiryFormValues = z.infer<typeof teamInquirySchema>
