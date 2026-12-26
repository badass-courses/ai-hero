import { redisTestClient } from './redis-test-client'

/**
 * The Redis the sign-in limit needs, for tests. In memory by default. Set
 * AIH_COUPON_TRIES_REDIS_URL to a disposable loopback Redis to run the real
 * scripts instead; CI does both.
 */
export type SignInTriesStore = {
	eval(
		script: string,
		keys: string[],
		args: (string | number)[],
	): Promise<number>
	/** How many refused links a network holds. */
	held(network: string): Promise<number>
	/** Milliseconds until Redis drops a key, or negative if it never will. */
	expiresIn(key: string): Promise<number>
	clear(): Promise<void>
}
const PREFIX = 'auth:refused-sign-ins'

function memoryStore(): SignInTriesStore {
	const sets = new Map<string, Map<string, number>>()
	const warned = new Set<string>()
	const set = (key: string) => {
		if (!sets.has(key)) sets.set(key, new Map())
		return sets.get(key)!
	}
	return {
		async eval(script, [refusedKey = '', secondKey = ''], args) {
			const now = Number(args[0])
			const window = Number(args[1])
			const link = String(args[2])
			const refused = set(refusedKey)
			if (script.includes("'NX'")) {
				for (const [held, at] of refused)
					if (at <= now - window) refused.delete(held)
				if (refused.size < Number(args[2])) return 1
				if (warned.has(secondKey)) return 0
				warned.add(secondKey)
				return -1
			}
			if (args.length === 4) {
				if (set(secondKey).has(link)) return 0
				refused.set(`${link}:${args[3]}`, now)
				return 1
			}
			set(secondKey).set(link, now)
			for (const held of refused.keys())
				if (held.startsWith(link)) refused.delete(held)
			return 1
		},
		held: async (network) => sets.get(`${PREFIX}:${network}`)?.size ?? 0,
		expiresIn: async () => -1,
		async clear() {
			sets.clear()
			warned.clear()
		},
	}
}

function redisStore(url: URL): SignInTriesStore {
	const number = redisTestClient(url)
	return {
		eval: (script, keys, args) =>
			number('EVAL', script, keys.length, ...keys, ...args),
		held: (network) => number('ZCARD', `${PREFIX}:${network}`),
		expiresIn: (key) => number('PTTL', `${PREFIX}:${key}`),
		async clear() {
			await number('FLUSHDB')
		},
	}
}

export const signInTriesStore = () =>
	process.env.AIH_COUPON_TRIES_REDIS_URL
		? redisStore(new URL(process.env.AIH_COUPON_TRIES_REDIS_URL))
		: memoryStore()
