import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Course Builder's redeem action runs on our server and calls our own redeem
 * route, so that request carries the server's address. The commerce-next patch
 * adds the visitor's address under this header, signed.
 */
export const REDEEM_VISITOR_HEADER = 'x-aih-redeem-visitor'

/**
 * The visitor our own server is redeeming for. An empty string means our
 * server sent it but had no address. Null means the header is missing, stale
 * or not ours, so the request speaks for itself.
 */
export function redeemVisitor(from: Headers): string | null {
	const secret = process.env.NEXTAUTH_SECRET
	const match = /^(\d+)\.([0-9a-f]{64})\.(.*)$/.exec(
		from.get(REDEEM_VISITOR_HEADER) ?? '',
	)
	if (!secret || !match) return null
	const [, expires = '', signature = '', address = ''] = match
	const expected = createHmac('sha256', secret)
		.update(`redeem-visitor:v1:${expires}:${address}`)
		.digest()
	if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return null
	return Number(expires) > Date.now() ? address : null
}
