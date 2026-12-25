import 'server-only'

import { log } from '@/server/logger'
import Typesense, { type Client as TypesenseClient } from 'typesense'

/** A key from the settings, without the spaces or newline a paste can add. */
function keyFrom(name: 'TYPESENSE_READ_API_KEY' | 'TYPESENSE_WRITE_API_KEY') {
	return process.env[name]?.trim() || undefined
}

export function isTypesenseReadConfigured() {
	return Boolean(
		process.env.NEXT_PUBLIC_TYPESENSE_HOST &&
		(keyFrom('TYPESENSE_READ_API_KEY') || keyFrom('TYPESENSE_WRITE_API_KEY')),
	)
}

/** Why the key was turned down, or `null` when something else went wrong. */
function refusal(error: unknown) {
	const { httpStatus, code } = (error ?? {}) as {
		httpStatus?: unknown
		code?: unknown
	}
	if (httpStatus === 401 || httpStatus === 403) return { httpStatus }
	// Node won't send a key with, say, a curly quote in it.
	return code === 'ERR_INVALID_CHAR' ? { code } : null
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
	const writeKey = keyFrom('TYPESENSE_WRITE_API_KEY')
	const firstKey = keyFrom('TYPESENSE_READ_API_KEY') ?? writeKey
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
		const refused = refusal(error)
		if (!refused || !writeKey || writeKey === firstKey) throw error
		void log.warn('typesense.read.key-refused', refused)
		return read(clientFor(writeKey))
	}
}
