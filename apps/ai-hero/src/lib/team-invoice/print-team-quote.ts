import { createHash } from 'node:crypto'
import { INVOICE_ISSUER_LINES } from '@/lib/invoice-issuer'

import type { TeamQuoteResult } from './team-quote'

const money = new Intl.NumberFormat('en-US', {
	style: 'currency',
	currency: 'USD',
})
const pacificDate = new Intl.DateTimeFormat('en-US', {
	timeZone: 'America/Los_Angeles',
	year: 'numeric',
	month: 'long',
	day: 'numeric',
})
const pacificTime = new Intl.DateTimeFormat('en-US', {
	timeZone: 'America/Los_Angeles',
	hour: 'numeric',
	minute: '2-digit',
})

const escapeHtml = (text: string) =>
	text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;')

const styles = `
:root { color-scheme: light dark; font: 1rem/1.5 system-ui, sans-serif; }
body { margin: auto; max-width: 42rem; padding: 2rem 1rem; }
h1, h2, p { margin: 0 0 1rem; }
dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: .5rem 1rem; margin: 2rem 0; }
dd { margin: 0; overflow-wrap: anywhere; }
dt, th, tfoot { font-weight: 700; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: .55rem 0; border-bottom: 1px solid; text-align: end; }
th:first-child, td:first-child { text-align: start; }
.quote-note, .actions { margin-top: 1rem; }
.next { overflow-wrap: anywhere; break-inside: avoid; }
button { font: inherit; padding: .5rem 1rem; cursor: pointer; }
@media print {
  :root { color-scheme: light; }
  body { max-width: none; padding: 0; }
  .actions { display: none; }
  table { break-inside: avoid; }
}`
const printScript = `const button = document.getElementById('print'); button.hidden = false; button.addEventListener('click', () => window.print());`
const hash = (content: string) =>
	`'sha256-${createHash('sha256').update(content).digest('base64')}'`
const headers = {
	'Cache-Control': 'private, no-store',
	'Content-Type': 'text/html; charset=utf-8',
	'Content-Security-Policy': `default-src 'none'; style-src ${hash(styles)}; script-src ${hash(printScript)}; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
	'Referrer-Policy': 'no-referrer',
	'X-Content-Type-Options': 'nosniff',
	'X-Robots-Tag': 'noindex, nofollow',
}

function document(title: string, body: string, status: number): Response {
	return new Response(
		`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>${styles}</style></head><body><main>${body}</main></body></html>`,
		{ headers, status },
	)
}

export function printTeamQuote(result: TeamQuoteResult): Response {
	const product =
		result.kind === 'quoted' ? result.quote.product : result.product
	const factories = product === 'software-factories'
	const teamPath = factories
		? '/for-your-team'
		: '/workshops/ai-coding-crash-course/for-teams'
	const formPath = factories
		? '/team-quote?product=software-factories'
		: '/team-quote'
	if (result.kind === 'contact-us') {
		return document(
			'Get a quote for a larger team',
			`<h1>Get a quote for a larger team</h1><p>Need more than 100 seats? Tell us what your team needs and we’ll help with a quote.</p><p><a href="${teamPath}#contact">Talk to us</a></p>`,
			200,
		)
	}
	if (result.kind !== 'quoted') {
		const { status, message } =
			result.kind === 'invalid'
				? { status: 400, message: result.message }
				: result.kind === 'rate-limited'
					? {
							status: 429,
							message:
								'Too many quote requests. Try again later or contact us from the team page.',
						}
					: {
							status: 503,
							message:
								'We couldn’t price these seats right now. Try again, or contact us from the team page.',
						}
		return document(
			'Quote unavailable',
			`<h1>Couldn’t make a quote</h1><p>${escapeHtml(message)}</p><p><a href="${formPath}">Back to the quote form</a></p>`,
			status,
		)
	}
	const quote = result.quote
	const teamUrl = `www.aihero.dev${teamPath}${factories ? '#software-factories' : ''}`
	const checkout = `${teamPath}#${factories ? 'software-factories' : 'seats'}`
	const invoice = factories
		? '/for-your-team#c5-team-invoice'
		: `${teamPath}?quoteSeats=${quote.seats}#invoice`
	const body = `
<p>AI Hero</p>
<h1>Team training quote</h1>
<h2>From</h2>
<p><strong>${escapeHtml(quote.productName)}</strong><br>${INVOICE_ISSUER_LINES.map(escapeHtml).join('<br>')}</p>
<dl>
<dt>Prepared for</dt><dd>${escapeHtml(quote.companyName)}</dd>
<dt>Reference</dt><dd>${escapeHtml(quote.reference)}</dd>
<dt>Issued</dt><dd><time datetime="${quote.issuedAt.toISOString()}">${pacificDate.format(quote.issuedAt)}</time> (Pacific)</dd>
<dt>Currency</dt><dd>${quote.currency.toUpperCase()}</dd>
</dl>
<table aria-label="Quoted training seats">
<thead><tr><th scope="col">Product</th><th scope="col">Seats</th><th scope="col">Per seat</th></tr></thead>
<tbody><tr><td>${escapeHtml(quote.productName)}</td><td>${quote.seats}</td><td>${money.format(quote.unitAmount / 100)}</td></tr></tbody>
<tfoot><tr><th scope="row" colspan="2">Total</th><td>${money.format(quote.total / 100)}</td></tr></tfoot>
</table>
<p class="quote-note">Price valid through <time datetime="${quote.validThrough.toISOString()}">${pacificDate.format(quote.validThrough)} at ${pacificTime.format(quote.validThrough)}</time> Pacific. This quote is not an invoice.</p>
<p class="next">A quote alone does not hold the price. ${factories ? 'To request a Net 30 invoice' : 'To pay by card or request an invoice'}, visit
<a href="https://${teamUrl}">${teamUrl}</a>.</p>
<div class="actions"><p>${factories ? `<a href="${invoice}">Request an invoice</a> · <a href="${checkout}">See team pricing</a>` : `<a href="${checkout}">Buy team seats</a> · <a href="${invoice}">Request an invoice for ${quote.seats} seats</a>`} · <a href="${formPath}">Change quote</a></p>
<button type="button" id="print" hidden>Print / Save as PDF</button></div>
<script>${printScript}</script>`
	return document('AI Hero team training quote', body, 200)
}
