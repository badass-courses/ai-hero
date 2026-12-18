import type { InquiryPayload, InboundInquiryV1 } from './team-inquiry-schema'

export const seats = {
	inquiryIntent: 'self_paced_seats',
	requestKind: 'quote',
	products: ['ai_coding_crash_course'],
	learnerSeats: 5,
	reportingNeed: 'web_dashboard',
} satisfies InquiryPayload
export const license = {
	inquiryIntent: 'org_license',
	seatTier: '250',
	targetTimeline: 'this_month',
	reportingNeed: 'weekly_csv',
	curriculumInputInterest: true,
} satisfies InquiryPayload
export const live = {
	inquiryIntent: 'partner_live_training',
	companyCountryIso: 'US',
	deliveryLocation: 'same_as_company',
	learnerCountBand: '10-25',
	deliveryFormat: 'either',
	topics: ['ai_coding_workflow'],
	targetTimeline: 'later',
	partnerPreference: 'no_preference',
	openToSelfPacedSeats: false,
} satisfies InquiryPayload
export const speaking = {
	inquiryIntent: 'bespoke_matt_or_speaking',
	engagementKind: 'public_conference',
	eventDate: 'flexible',
	format: 'remote',
	expectedAudienceSize: '800_plus',
	publicVideoPublished: true,
	budgetBand: 'unpaid',
} satisfies InquiryPayload
export const inquiry = {
	schemaVersion: '2026-12-18.v1',
	submittedAt: '2026-12-18T14:00:00.000Z',
	sourcePage: '/for-your-team',
	contact: {
		name: 'Test Person',
		email: 'team@example.test',
		companyName: 'Test Company',
	},
	payload: seats,
} satisfies InboundInquiryV1
