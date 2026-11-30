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

	it('elects one step outcome, and only the reservation owner can release it', async () => {
		const { admitSignupSurveyStepOutcome, settleSignupSurveyAnswer } =
			await import('./request-state.server')
		const session = randomUUID()
		const admit = (action: 'answered' | 'skipped') =>
			admitSignupSurveyStepOutcome(session, 1, action)
		const [answer, skip] = await Promise.all([
			admit('answered'),
			admit('skipped'),
		])
		expect(
			[answer, skip].filter(({ status }) => status === 'admitted'),
		).toHaveLength(1)
		if (answer.status === 'admitted' && answer.claim) {
			expect(skip.status).toBe('busy')
			await settleSignupSurveyAnswer(session, 1, 'not-the-owner', false)
			expect((await admit('skipped')).status).toBe('busy')
			await settleSignupSurveyAnswer(session, 1, answer.claim, true)
			expect((await admit('skipped')).status).toBe('ignored')
			expect(await admit('answered')).toEqual({
				status: 'admitted',
				claim: undefined,
			})
		} else {
			expect(answer.status).toBe('ignored')
		}
		expect(
			await command('TTL', `signup-survey:step:${session}:1`),
		).toBeGreaterThan(0)

		// If settlement is never delivered, the pending key is bounded
		// independently of the 15-minute answer grant.
		const abandoned = await admitSignupSurveyStepOutcome(session, 3, 'answered')
		expect(abandoned.status).toBe('admitted')
		const pendingTtl = await command('TTL', `signup-survey:step:${session}:3`)
		expect(pendingTtl).toBeGreaterThan(0)
		expect(pendingTtl).toBeLessThanOrEqual(30)

		const failed = await admitSignupSurveyStepOutcome(session, 2, 'answered')
		if (failed.status !== 'admitted' || !failed.claim)
			throw new Error('No reservation')
		await settleSignupSurveyAnswer(session, 2, failed.claim, false)
		expect(
			(await admitSignupSurveyStepOutcome(session, 2, 'skipped')).status,
		).toBe('admitted')
		expect(
			(await admitSignupSurveyStepOutcome(session, 2, 'answered')).status,
		).toBe('ignored')
	})

	it.each(['12345678901234567890', '0001234'])(
		'keeps digit-only identity %s exact through Upstash deserialization',
		async (id) => {
			const {
				markSignupSurveyOwnership,
				readSignupSurveyOwnership,
				readSignupSurveyIdentity,
				signupSurveyIdentityKey,
			} = await import('./request-state.server')
			const session = randomUUID()
			await markSignupSurveyOwnership(session, id)
			const ttl = await command('TTL', `signup-survey:ownership:${session}`)
			expect(ttl).toBeGreaterThan(24 * 60 * 60)
			expect(ttl).toBeLessThanOrEqual(48 * 60 * 60)
			await redis.set(signupSurveyIdentityKey(session), id)
			expect(await readSignupSurveyOwnership(session)).toBe(id)
			expect(await readSignupSurveyIdentity(session)).toBe(id)
		},
	)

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
