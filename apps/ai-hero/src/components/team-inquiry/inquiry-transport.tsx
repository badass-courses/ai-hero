import { createHmac, timingSafeEqual } from 'node:crypto'
import * as React from 'react'
import { formatInTimeZone } from 'date-fns-tz'

import { deriveInquiryRouting } from './inquiry-routing'
import {
	inboundInquiryV1Schema,
	type InboundInquiryV1,
} from './team-inquiry-schema'

const start = '---INBOUND-TRIAGE-JSON-V1---'
const end = '---END-INBOUND-TRIAGE-JSON-V1---'
const signatureMarker = '---INBOUND-TRIAGE-SIG-V1---'

function escapeMarkers(value: string) {
	return value
		.replaceAll(start, '[removed]')
		.replaceAll(end, '[removed]')
		.replaceAll(signatureMarker, '[removed]')
}

export function signInboundInquiry(json: string, secret?: string) {
	if (!secret?.trim()) return undefined
	return createHmac('sha256', secret).update(json, 'utf8').digest('hex')
}

export function verifyInboundInquirySignature(
	json: string,
	signature?: string,
	secret?: string,
) {
	if (!signature || !/^[a-f0-9]{64}$/.test(signature)) return false
	const expected = signInboundInquiry(json, secret)
	return (
		!!expected &&
		timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'))
	)
}

// Use text nodes so HTML and Markdown in answers cannot change the signed bytes.
export function InquiryEmail({ body }: { body: string }) {
	return (
		<pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
			{body}
		</pre>
	)
}

const VERBATIM_FIELDS = new Set([
	'eventOrOrgUrl',
	'eventCity',
	'partnerPreferenceName',
	'eventDate',
	'eventDateEnd',
])

function describe(key: string, value: unknown): string {
	if (Array.isArray(value)) return value.map((item) => describe(key, item)).join(', ')
	if (typeof value === 'boolean') return value ? 'Yes' : 'No'
	if (VERBATIM_FIELDS.has(key)) return String(value)
	return String(value).replaceAll('_', ' ')
}

export function serializeInboundInquiry(
	input: InboundInquiryV1,
	secret?: string,
	invoice?: { source: string; loadedAt: string },
) {
	// Parsing fixes key order and drops unknown fields before signing.
	const derived = deriveInquiryRouting(input.payload)
	const inquiry = inboundInquiryV1Schema.parse({ ...input, derived })
	const { payload, contact, sourcePage, submittedAt, message } = inquiry
	let tag: string
	switch (payload.inquiryIntent) {
		case 'self_paced_seats':
			tag = 'Team Seats · ' + payload.learnerSeats
			break
		case 'org_license':
			tag =
				'Org License · ' +
				(payload.seatTier === '500_plus' ? '500+' : payload.seatTier)
			break
		case 'partner_live_training':
			tag = 'Live Training · ' + payload.companyCountryIso
			break
		case 'bespoke_matt_or_speaking':
			tag = 'Speaking & Events'
			break
	}
	const subject = escapeMarkers(
		invoice && payload.inquiryIntent === 'self_paced_seats'
			? `Crash Course team invoice request from ${contact.companyName} (${payload.learnerSeats} seats)`
			: `[${tag}] ${contact.companyName}`,
	)
	const summary = [
		subject,
		`Name: ${contact.name}${contact.roleTitle ? ' (' + contact.roleTitle + ')' : ''}`,
		`Email: ${contact.email}`,
		...Object.entries(payload)
			.filter(
				([key, value]) =>
					key !== 'inquiryIntent' &&
					value !== undefined &&
					!(Array.isArray(value) && value.length === 0),
			)
			.map(([key, value]) => {
				const label = key.replace(/([A-Z])/g, ' $1').toLowerCase()
				return (
					label.charAt(0).toUpperCase() +
					label.slice(1) +
					': ' +
					describe(key, value)
				)
			}),
		...(invoice && payload.inquiryIntent === 'self_paced_seats'
			? [
					`Crash Course seats requested: ${payload.learnerSeats}`,
					`Received (Pacific): ${formatInTimeZone(submittedAt, 'America/Los_Angeles', 'yyyy-MM-dd h:mm:ss a zzz')}`,
					`Form Load Time: ${invoice.loadedAt}`,
					`Source (from form): ${invoice.source}`,
				]
			: []),
		`URL: ${sourcePage}`,
		...(message
			? [
					'',
					'Message:',
					...message.split(/\r\n?|\n/).map((line) => '> ' + line),
				]
			: []),
	].join('\n')
	// Escape the first hyphen in JSON so addresses and URLs survive decoding intact.
	const json = JSON.stringify(inquiry).replaceAll(
		/-(?=--(?:END-)?INBOUND-TRIAGE-(?:JSON|SIG)-V1---)/g,
		'\\u002d',
	)
	const signature = signInboundInquiry(json, secret)
	const body = [
		escapeMarkers(summary),
		'',
		start,
		json,
		end,
		...(signature ? [signatureMarker, signature] : []),
	].join('\n')
	return { subject, body, derived, signature }
}
