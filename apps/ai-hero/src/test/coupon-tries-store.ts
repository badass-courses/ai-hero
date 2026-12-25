import { createConnection } from 'node:net'

/**
 * The Redis the coupon check needs, for tests. In memory by default. Set
 * AIH_COUPON_TRIES_REDIS_URL to a disposable loopback Redis to run the real
 * script instead; CI does both.
 */
export type CouponTriesStore = {
	eval(script: string, keys: string[], args: (string | number)[]): Promise<number>
	zrem(key: string, member: string): Promise<number>
	/** How many places a network holds. */
	held(network: string): Promise<number>
	/** Milliseconds until Redis drops a key, or negative if it never will. */
	expiresIn(key: string): Promise<number>
	clear(): Promise<void>
}
const PREFIX = 'coupon:unknown-codes'

function memoryStore(): CouponTriesStore {
	const places = new Map<string, Map<string, number>>()
	const warned = new Set<string>()
	return {
		async eval(_script, [key = '', warnedKey = ''], args) {
			const [now, window, limit] = args.map(Number) as [number, number, number]
			const code = String(args[3])
			const codes = places.get(key) ?? new Map<string, number>()
			places.set(key, codes)
			for (const [held, at] of codes) if (at <= now - window) codes.delete(held)
			if (codes.has(code)) return 1
			if (codes.size >= limit) {
				if (warned.has(warnedKey)) return 0
				warned.add(warnedKey)
				return -1
			}
			codes.set(code, now)
			return 1
		},
		zrem: async (key, member) => Number(places.get(key)?.delete(member) ?? 0),
		held: async (network) => places.get(`${PREFIX}:${network}`)?.size ?? 0,
		expiresIn: async () => -1,
		async clear() {
			places.clear()
			warned.clear()
		},
	}
}

function redisStore(url: URL): CouponTriesStore {
	if (url.hostname !== '127.0.0.1')
		throw new Error('AIH_COUPON_TRIES_REDIS_URL must be a loopback Redis')
	const send = (...command: (string | number)[]) =>
		new Promise<string[]>((resolve, reject) => {
			const socket = createConnection(Number(url.port), url.hostname)
			socket.on('error', reject)
			socket.once('data', (data) => {
				socket.end()
				const lines = data.toString().split('\r\n')
				if (lines[0]?.startsWith('-')) reject(new Error(lines[0]))
				else resolve(lines)
			})
			socket.write(
				`*${command.length}\r\n${command
					.map((part) => `$${Buffer.byteLength(String(part))}\r\n${part}\r\n`)
					.join('')}`,
			)
		})
	const number = async (...command: (string | number)[]) =>
		Number((await send(...command))[0]?.slice(1))
	return {
		eval: (script, keys, args) =>
			number('EVAL', script, keys.length, ...keys, ...args),
		zrem: (key, member) => number('ZREM', key, member),
		held: (network) => number('ZCARD', `${PREFIX}:${network}`),
		expiresIn: (key) => number('PTTL', `${PREFIX}:${key}`),
		async clear() {
			await send('FLUSHDB')
		},
	}
}

export const couponTriesStore = () =>
	process.env.AIH_COUPON_TRIES_REDIS_URL
		? redisStore(new URL(process.env.AIH_COUPON_TRIES_REDIS_URL))
		: memoryStore()
