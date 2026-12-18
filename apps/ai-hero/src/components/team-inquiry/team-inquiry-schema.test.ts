import { describe, expect, it } from 'vitest'

import { countries } from './countries'
import {
	inquiry,
	seats,
	live,
	license,
	speaking,
} from './inquiry-fixtures.test-support'
import { deriveInquiryRouting } from './inquiry-routing'
import {
	inboundInquiryV1Schema,
	inquiryPayloadSchema,
} from './team-inquiry-schema'

describe('InboundInquiryV1', () => {
	it.each([seats, live, license, speaking])(
		'accepts $inquiryIntent',
		(payload) => {
			expect(
				inboundInquiryV1Schema.parse({ ...inquiry, payload }).payload,
			).toEqual(payload)
		},
	)
	it('requires the contract version and a valid contact', () => {
		expect(
			inboundInquiryV1Schema.safeParse({ ...inquiry, schemaVersion: '1' })
				.success,
		).toBe(false)
		expect(
			inboundInquiryV1Schema.safeParse({
				...inquiry,
				contact: { ...inquiry.contact, email: 'bad' },
			}).success,
		).toBe(false)
	})
	it('supports the complete country list and both seat limits', () => {
		expect(Object.keys(countries)).toHaveLength(249)
		for (const learnerSeats of [1, 10000])
			expect(
				inquiryPayloadSchema.parse({
					...seats,
					reportingNeed: undefined,
					learnerSeats,
				}),
			).toEqual({ ...seats, learnerSeats })
	})
	it.each([
		{ ...seats, products: [] },
		{ ...seats, learnerSeats: 0 },
		{ ...seats, learnerSeats: 1.5 },
		{ ...seats, learnerSeats: 10001 },
		{ ...license, estimatedSeats: 0 },
		{ ...license, seatTier: '20' },
		{ ...live, companyCountryIso: 'ZZ' },
		{ ...live, companyCountryIso: 'Germany' },
		{ ...live, topics: [] },
		{ ...live, deliveryLocation: 'other_country' },
		{ ...speaking, eventDate: '2027-02-29' },
		{ ...speaking, eventDate: '2027-02-20', eventDateEnd: '2027-02-19' },
		{ ...speaking, eventOrOrgUrl: 'javascript:void(0)' },
		{ ...speaking, format: 'in_person' },
	])('rejects invalid facts %#', (payload) =>
		expect(inquiryPayloadSchema.safeParse(payload).success).toBe(false),
	)
})

describe('deriveInquiryRouting', () => {
	it.each(['DE', 'CH', ' de ', ' ch '])(
		'gives either %s location priority over preference',
		(code) => {
			const normalized = code.trim().toUpperCase()
			for (const [companyCountryIso, deliveryCountryIso] of [
				[code, ' us '],
				['gb', code],
			] as const) {
				expect(
					deriveInquiryRouting({
						...live,
						companyCountryIso,
						deliveryLocation: 'other_country',
						deliveryCountryIso,
						partnerPreference: 'this_dot_labs',
					}),
				).toEqual({
					cartridgeLaneHint: 'lane_2_partner_offload',
					partnerRouteHint: 'inovex_exclusive_3_2',
					authorityHint: 'switchboard_gt_5',
					countryResolution: {
						companyCountryIso:
							companyCountryIso === code ? normalized : 'GB',
						deliveryCountryIso:
							deliveryCountryIso === code ? normalized : 'US',
					},
				})
			}
		},
	)
	it.each(
		'AT BE BG HR CY CZ DK EE FI FR GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB'.split(
			' ',
		),
	)('checks preferences for %s', (companyCountryIso) => {
		for (const partnerPreference of [
			'no_preference',
			'inovex',
			'this_dot_labs',
			'other',
		] as const) {
			expect(
				deriveInquiryRouting({ ...live, companyCountryIso, partnerPreference })
					.partnerRouteHint,
			).toBe(
				['inovex', 'no_preference'].includes(partnerPreference)
					? 'inovex_territory_4_4'
					: 'review_4_4_client_preference',
			)
		}
	})
	it('uses the training location too', () => {
		expect(
			deriveInquiryRouting({
				...live,
				deliveryLocation: 'other_country',
				deliveryCountryIso: 'NO',
			}).partnerRouteHint,
		).toBe('inovex_territory_4_4')
	})
	it('ignores stale deliveryCountryIso when training is remote or same as company', () => {
		expect(
			deriveInquiryRouting({
				...live,
				companyCountryIso: 'US',
				deliveryLocation: 'remote',
				deliveryCountryIso: 'DE',
			}),
		).toEqual({
			cartridgeLaneHint: 'lane_2_partner_offload',
			partnerRouteHint: 'this_dot_labs',
			authorityHint: 'switchboard_gt_5',
		})
		expect(
			deriveInquiryRouting({
				...live,
				companyCountryIso: 'US',
				deliveryLocation: 'same_as_company',
				deliveryCountryIso: 'CH',
			}),
		).toEqual({
			cartridgeLaneHint: 'lane_2_partner_offload',
			partnerRouteHint: 'this_dot_labs',
			authorityHint: 'switchboard_gt_5',
			countryResolution: {
				companyCountryIso: 'US',
				deliveryCountryIso: 'US',
			},
		})
	})
	it.each(['US', 'BR', 'AU', 'JP'])(
		'routes %s to This Dot Labs',
		(companyCountryIso) => {
			expect(
				deriveInquiryRouting({
					...live,
					companyCountryIso,
					partnerPreference: 'inovex',
				}).partnerRouteHint,
			).toBe('this_dot_labs')
		},
	)
	it('separates small seat requests, larger deals and enterprise or speaking inquiries', () => {
		expect(deriveInquiryRouting(seats)).toEqual({
			cartridgeLaneHint: 'team_sales_self_paced',
			authorityHint: 'desk_small_deal_le_5',
		})
		expect(
			deriveInquiryRouting({ ...seats, learnerSeats: 6 }).authorityHint,
		).toBe('switchboard_gt_5')
		expect(deriveInquiryRouting(license)).toEqual({
			cartridgeLaneHint: 'enterprise_org_license',
			authorityHint: 'joel_enterprise_or_talent',
		})
		expect(deriveInquiryRouting(speaking)).toEqual({
			cartridgeLaneHint: 'lane_1_or_2_or_4_triage',
			authorityHint: 'joel_enterprise_or_talent',
		})
	})
})
