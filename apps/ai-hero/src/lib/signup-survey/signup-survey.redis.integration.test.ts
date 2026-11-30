import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { promisify } from 'node:util'
import { Redis } from '@upstash/redis'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const exec = promisify(execFile)
const url = process.env.SIGNUP_SURVEY_REDIS_URL
let rest: Server
let redis: Redis
vi.mock('@/server/redis-client', () => ({ redis }))

async function command(...args: string[]): Promise<unknown> {
	const { stdout } = await exec('redis-cli', ['-u', url!, '--json', ...args], {
		timeout: 3000,
	})
	return JSON.parse(stdout)
}

describe.skipIf(!url)('signup survey on Redis', () => {
	beforeAll(async () => {
		const target = new URL(url!)
		if (
			target.protocol !== 'redis:' ||
			!['127.0.0.1', 'localhost'].includes(target.hostname) ||
			target.username ||
			target.password
		) {
			throw new Error(
				'Use an isolated credential-free loopback Redis test instance',
			)
		}
		// Adapt the Upstash REST envelope to real Redis. Neither the command
		// encoding from the real SDK nor the Redis Lua/TTL semantics are stubbed.
		rest = createServer(async (req, res) => {
			try {
				let body = ''
				for await (const chunk of req) body += chunk
				const args: unknown = JSON.parse(body)
				if (
					!Array.isArray(args) ||
					!['GET', 'SET', 'EVAL'].includes(String(args[0]).toUpperCase())
				)
					throw new Error('Unsupported test command')
				res.end(JSON.stringify({ result: await command(...args.map(String)) }))
			} catch {
				res.statusCode = 500
				res.end(JSON.stringify({ error: 'Redis command failed' }))
			}
		})
		await new Promise<void>((resolve, reject) =>
			rest.once('error', reject).listen(0, '127.0.0.1', resolve),
		)
		const address = rest.address()
		if (!address || typeof address === 'string')
			throw new Error('No Redis bridge port')
		redis = new Redis({
			url: `http://127.0.0.1:${address.port}`,
			token: 'test',
			enableAutoPipelining: false,
		})
	})

	afterAll(async () => {
		if (rest) await new Promise<void>((resolve) => rest.close(() => resolve()))
	})

	it('elects one step outcome atomically even when answer and skip race', async () => {
		const { admitSignupSurveyStepOutcome } =
			await import('./request-state.server')
		const session = randomUUID()
		const actions = ['answered', 'skipped'] as const
		const results = await Promise.all(
			actions.map((action) => admitSignupSurveyStepOutcome(session, 1, action)),
		)
		expect(results.filter(Boolean)).toHaveLength(1)
		const winner = actions[results[0] ? 0 : 1]
		expect(await admitSignupSurveyStepOutcome(session, 1, winner)).toBe(true)
		expect(
			await admitSignupSurveyStepOutcome(
				session,
				1,
				winner === 'answered' ? 'skipped' : 'answered',
			),
		).toBe(false)
		expect(
			await command('TTL', `signup-survey:step:${session}:1`),
		).toBeGreaterThan(0)
	})

	it('caps one grant atomically, expires its keys, claims NX once and reads a stored identity', async () => {
		const {
			admitSignupSurveyRequest,
			claimSignupSurveyTelemetry,
			readSignupSurveyIdentity,
			signupSurveyIdentityKey,
		} = await import('./request-state.server')
		const session = randomUUID()
		const attempts = await Promise.all(
			Array.from({ length: 42 }, () => admitSignupSurveyRequest(session)),
		)
		expect(attempts.filter(Boolean)).toHaveLength(40)
		expect(await admitSignupSurveyRequest(randomUUID())).toBe(true)
		const claims = await Promise.all([
			claimSignupSurveyTelemetry(session, 'shown:1'),
			claimSignupSurveyTelemetry(session, 'shown:1'),
		])
		expect(claims.filter(Boolean)).toHaveLength(1)
		for (const key of [
			`signup-survey:requests:${session}`,
			`signup-survey:telemetry:${session}:shown:1`,
		]) {
			const ttl = await command('TTL', key)
			expect(ttl).toBeGreaterThan(0)
			expect(ttl).toBeLessThanOrEqual(900)
		}
		expect(await readSignupSurveyIdentity(session)).toBeNull()
		await redis.set(signupSurveyIdentityKey(session), 'test-contact', {
			ex: 900,
		})
		expect(await readSignupSurveyIdentity(session)).toBe('test-contact')
	}, 15_000)
})
