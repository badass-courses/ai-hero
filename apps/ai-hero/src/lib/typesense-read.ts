import 'server-only'

import { log } from '@/server/logger'
import Typesense, { type Client as TypesenseClient } from 'typesense'

export function isTypesenseReadConfigured() {
	return Boolean(
		process.env.NEXT_PUBLIC_TYPESENSE_HOST &&
		(process.env.TYPESENSE_READ_API_KEY || process.env.TYPESENSE_WRITE_API_KEY),
	)
}

function refusedStatus(error: unknown) {
	const status = (error as { httpStatus?: unknown } | null)?.httpStatus
	return status === 401 || status === 403 ? status : null
}

/**
 * Runs a server-side read with the read-only key. When that key is not set, or
 * is refused, the read runs with the write key instead, so a wrong setting
 * shows up as a warning and not as a broken search page.
 *
 * The browser's key is no substitute: its results leave out content the server
 * returns, such as cohorts and workshops.
 */
export async function readFromTypesense<T>(
	read: (client: TypesenseClient) => Promise<T>,
	{ connectionTimeoutSeconds = 5 }: { connectionTimeoutSeconds?: number } = {},
): Promise<T> {
	const host = process.env.NEXT_PUBLIC_TYPESENSE_HOST
	const writeKey = process.env.TYPESENSE_WRITE_API_KEY
	const firstKey = process.env.TYPESENSE_READ_API_KEY || writeKey
	if (!host || !firstKey) throw new Error('Typesense is not configured')

	const clientFor = (apiKey: string) =>
		new Typesense.Client({
			nodes: [{ host, port: 443, protocol: 'https' }],
			apiKey,
			connectionTimeoutSeconds,
		})

	try {
		return await read(clientFor(firstKey))
	} catch (error) {
		const httpStatus = refusedStatus(error)
		if (!httpStatus || !writeKey || writeKey === firstKey) throw error
		void log.warn('typesense.read.key-refused', { httpStatus })
		return read(clientFor(writeKey))
	}
}
