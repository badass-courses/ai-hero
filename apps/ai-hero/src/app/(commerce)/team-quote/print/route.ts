import { printTeamQuote } from '@/lib/team-invoice/print-team-quote'
import { teamQuoteServerDeps } from '@/lib/team-invoice/team-invoice-server'
import { createTeamQuote } from '@/lib/team-invoice/team-quote'

const BODY_LIMIT_BYTES = 2_048

/** Only a small native HTML form body; no multipart uploads or URL data. */
async function readQuoteForm(request: Request) {
	const contentType = request.headers
		.get('content-type')
		?.split(';')[0]
		?.trim()
		.toLowerCase()
	if (contentType !== 'application/x-www-form-urlencoded' || !request.body)
		return null
	const reader = request.body.getReader()
	const bytes = new Uint8Array(BODY_LIMIT_BYTES)
	let size = 0
	try {
		for (;;) {
			const { done, value } = await reader.read()
			if (done) break
			if (size + value.length > bytes.length) {
				await reader.cancel()
				return null
			}
			bytes.set(value, size)
			size += value.length
		}
	} finally {
		reader.releaseLock()
	}
	const fields = new URLSearchParams(
		new TextDecoder().decode(bytes.subarray(0, size)),
	)
	if (fields.getAll('product').length > 1) return null
	return {
		product: fields.get('product') ?? undefined,
		companyName: fields.get('companyName'),
		seats: fields.get('seats'),
	}
}

export async function POST(request: Request): Promise<Response> {
	let selectedProduct: 'crash-course' | 'software-factories' | undefined
	try {
		const input = await readQuoteForm(request)
		if (!input)
			return printTeamQuote({
				kind: 'invalid',
				message: 'Submit a company name and seat count on the quote form.',
			})
		if (
			input.product === 'crash-course' ||
			input.product === 'software-factories'
		)
			selectedProduct = input.product
		const ip =
			request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
		return printTeamQuote(
			await createTeamQuote(input, { ip }, teamQuoteServerDeps()),
		)
	} catch {
		return printTeamQuote({ kind: 'unavailable', product: selectedProduct })
	}
}
