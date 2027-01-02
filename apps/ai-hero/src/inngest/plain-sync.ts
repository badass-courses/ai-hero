import { NextRequest } from 'next/server'

const SERVE_PATH = '/api/inngest'

/**
 * A `PUT` makes the Inngest SDK register our functions, and the SDK registers
 * the address it was called on, query included. Nobody has to sign in for it,
 * so a caller must not be able to choose any part of that address.
 *
 * `serveHost` pins the host. This pins the rest: always our own path, never a
 * query. The body and headers stay, because a signed sync needs them.
 */
export function withPlainSyncAddress(
	handler: (request: NextRequest, context: undefined) => Promise<Response>,
) {
	return async (request: Request): Promise<Response> =>
		handler(
			new NextRequest(new URL(SERVE_PATH, request.url), {
				method: 'PUT',
				headers: request.headers,
				body: await request.text(),
			}),
			undefined,
		)
}
