import type { InboundInquiryV1, InquiryPayload } from './team-inquiry-schema'

const territory = new Set(
	'AT BE BG HR CY CZ DK EE FI FR GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB'.split(
		' ',
	),
)

function partnerRoute(
	payload: Extract<InquiryPayload, { inquiryIntent: 'partner_live_training' }>,
) {
	const countries = [payload.companyCountryIso, payload.deliveryCountryIso]
	if (countries.some((code) => code === 'DE' || code === 'CH'))
		return 'inovex_exclusive_3_2'
	if (!countries.some((code) => code && territory.has(code)))
		return 'this_dot_labs'
	return payload.partnerPreference === 'no_preference' ||
		payload.partnerPreference === 'inovex'
		? 'inovex_territory_4_4'
		: 'review_4_4_client_preference'
}

export function deriveInquiryRouting(
	payload: InquiryPayload,
): NonNullable<InboundInquiryV1['derived']> {
	switch (payload.inquiryIntent) {
		case 'self_paced_seats':
			return {
				cartridgeLaneHint: 'team_sales_self_paced',
				authorityHint:
					payload.learnerSeats <= 5
						? 'desk_small_deal_le_5'
						: 'switchboard_gt_5',
			}
		case 'org_license':
			return {
				cartridgeLaneHint: 'enterprise_org_license',
				authorityHint: 'joel_enterprise_or_talent',
			}
		case 'partner_live_training':
			return {
				cartridgeLaneHint: 'lane_2_partner_offload',
				partnerRouteHint: partnerRoute(payload),
				authorityHint: 'switchboard_gt_5',
			}
		case 'bespoke_matt_or_speaking':
			return {
				cartridgeLaneHint: 'lane_1_or_2_or_4_triage',
				authorityHint: 'joel_enterprise_or_talent',
			}
	}
}
