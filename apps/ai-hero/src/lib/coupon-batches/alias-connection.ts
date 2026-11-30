import type { PoolConnection } from 'mysql2/promise'

export type AcquireCouponAliasConnection = () => Promise<PoolConnection>

/** Destroy only the connection this optional lookup owns. Never reuse a socket
 * with an outstanding query, and never run a query on a late checkout. */
export async function withCouponAliasConnection<T>(
	acquire: AcquireCouponAliasConnection,
	signal: AbortSignal,
	query: (connection: PoolConnection) => Promise<T>,
): Promise<T> {
	const connection = await acquire()
	if (signal.aborted) {
		connection.release()
		signal.throwIfAborted()
	}
	const cancel = () => connection.destroy()
	signal.addEventListener('abort', cancel, { once: true })
	try {
		return await query(connection)
	} finally {
		signal.removeEventListener('abort', cancel)
		if (!signal.aborted) connection.release()
	}
}
