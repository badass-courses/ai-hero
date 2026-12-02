import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Redis } from '@upstash/redis'
import { expect, it } from 'vitest'

import {
	ACCEPTED_TEAM_INVOICE_RETAIN_UNTIL,
	readAcceptedTeamInvoice,
} from './accepted-team-invoice'
import { teamIpLimits } from './team-ip-limits'
import { teamInvoiceOrderKey } from './create-team-invoice'
import { teamInvoiceSchema } from './schema'
import {
	orderKeyPattern,
	teamInvoiceRedisStorage,
	unconfirmedAcceptedTeamInvoices,
} from './team-invoice-redis'

const exec = promisify(execFile)
const redisBin = process.env.AIH_TEST_REDIS_SERVER
const cliBin = process.env.AIH_TEST_REDIS_CLI ?? 'redis-cli'

// The fixture owns an isolated Unix socket and an HTTP shim. Execute the
// production Upstash client against Redis, rather than emulating SET/GET.
it.skipIf(!redisBin)(
	'round-trips the production adapter through real Redis',
	async () => {
		const cwd = await mkdtemp(join(tmpdir(), 'aih-redis-'))
		const child = spawn(
			redisBin!,
			[
				'--port',
				'0',
				'--unixsocket',
				'redis.sock',
				'--unixsocketperm',
				'700',
				'--save',
				'',
				'--appendonly',
				'no',
			],
			{ cwd },
		)
		const command = async (...args: string[]) => {
			const { stdout } = await exec(
				cliBin,
				['-s', 'redis.sock', '--json', ...args],
				{ cwd },
			)
			return JSON.parse(stdout)
		}
		const base64 = (value: unknown): unknown =>
			typeof value === 'string' && value !== 'OK'
				? Buffer.from(value).toString('base64')
				: Array.isArray(value)
					? value.map(base64)
					: value
		const server = createServer(async (req, res) => {
			try {
				const readOnly = req.headers.authorization === 'Bearer read-only'
				if (!readOnly && req.headers.authorization !== 'Bearer test-only')
					throw new Error('bad test auth')
				const chunks: Buffer[] = []
				for await (const chunk of req) chunks.push(chunk)
				const input = JSON.parse(Buffer.concat(chunks).toString())
				const run = async (args: string[]) => {
					const allowed = readOnly
						? ['get', 'scan']
						: ['get', 'set', 'del', 'scan', 'script', 'eval', 'evalsha']
					if (!allowed.includes(args[0]?.toLowerCase() ?? ''))
						throw new Error('unexpected test command')
					const result: unknown = await command(...args.map(String))
					return {
						result:
							req.headers['upstash-encoding'] === 'base64'
								? base64(result)
								: result,
					}
				}
				res.setHeader('Content-Type', 'application/json')
				// Execute pipelines in Redis order; the response is Upstash's wire format.
				if (req.url === '/pipeline') {
					const results = []
					for (const args of input) results.push(await run(args))
					res.end(JSON.stringify(results))
				} else {
					res.end(JSON.stringify(await run(input)))
				}
			} catch (error) {
				res.statusCode = 400
				res.end(JSON.stringify({ error: String(error) }))
			}
		})
		try {
			await new Promise<void>((resolve, reject) => {
				child.once('error', reject)
				child.once('exit', (code) => reject(new Error(`Redis exited: ${code}`)))
				child.stdout.on('data', (data: Buffer) => {
					if (
						data
							.toString()
							.toLowerCase()
							.includes('ready to accept connections')
					)
						resolve()
				})
			})
			server.listen(0, '127.0.0.1')
			await once(server, 'listening')
			const address = server.address()
			if (!address || typeof address === 'string')
				throw new Error('Missing local test port')
			const url = `http://127.0.0.1:${address.port}`
			const redis = new Redis({
				url,
				token: 'test-only',
			})
			const storage = teamInvoiceRedisStorage(redis)
			const startedAt = '2026-12-21T20:00:00.000Z'
			const request = teamInvoiceSchema.parse({
				productId: 'product-ma254',
				companyName: 'Example Co',
				billingEmail: 'billing@example.test',
				seats: 5,
				timestamp: startedAt,
				address: { line1: '1 Sandbox Way', country: 'US' },
				taxId: 'TEST123',
			})
			const order = {
				request,
				startedAt,
				priceLock: {
					currency: 'usd',
					unitAmount: 14900,
					amount: 74500,
					source: 'app-bulk',
					policy: 'app-sale:fixed',
					listUnitAmount: 29900,
					amountOff: 75000,
					saleCouponId: 'sale-id',
					saleExpiresAt: '2026-12-22T08:00:00.000Z',
					stripePriceId: 'price_test',
					stripeProductId: 'prod_test',
				},
			} as const
			const stored = readAcceptedTeamInvoice(order)
			expect(stored).not.toBeNull()
			const key = teamInvoiceOrderKey(request, new Date(startedAt))
			const old = 'o'.repeat(43)
			const fresh = 'f'.repeat(43)
			const legacy = 'l'.repeat(43)
			const expires = ACCEPTED_TEAM_INVOICE_RETAIN_UNTIL / 1000
			expect(key).toMatch(orderKeyPattern)
			expect(await storage.accepted.putIfAbsent(key, order)).toBe(true)
			expect(
				await storage.accepted.putIfAbsent(key, {
					...order,
					location: '/other',
				}),
			).toBe(false)
			expect(await command('EXPIRETIME', `${key}:accepted`)).toBe(expires)
			expect(await storage.accepted.get(key)).toEqual(stored)
			expect(await storage.accepted.get('wrong-key')).toBeNull()
			await storage.pending.put(legacy, { request, startedAt })
			expect(await storage.pending.get(legacy)).toEqual({ request, startedAt })
			await storage.accepted.bind(old, key, ACCEPTED_TEAM_INVOICE_RETAIN_UNTIL)
			expect(await redis.get(`team_invoice_pending:${old}`)).toBe(key)
			expect(await storage.pending.get(old)).toEqual(stored)
			expect(
				await command('TTL', `team_invoice_pending:${old}`),
			).toBeGreaterThan(1780)
			expect(await command('EXPIRETIME', `team_invoice_recovery:${old}`)).toBe(
				expires,
			)
			await command('EXPIREAT', `team_invoice_pending:${old}`, '1')
			expect(await storage.pending.get(old)).toBeNull()
			expect(await storage.accepted.findForRecovery(old)).toEqual(stored)
			await storage.accepted.bind(
				fresh,
				key,
				ACCEPTED_TEAM_INVOICE_RETAIN_UNTIL,
			)
			expect(await storage.pending.get(fresh)).toEqual(stored)
			const first = new Date(startedAt)
			expect(
				await storage.accepted.firstAttempt(
					key,
					first,
					ACCEPTED_TEAM_INVOICE_RETAIN_UNTIL,
				),
			).toBe(first.getTime())
			expect(
				await storage.accepted.firstAttempt(
					key,
					new Date(first.getTime() + 1000),
					ACCEPTED_TEAM_INVOICE_RETAIN_UNTIL,
				),
			).toBe(first.getTime())
			expect(await command('EXPIRETIME', `${key}:first-attempt`)).toBe(expires)
			const pending = []
			for await (const row of unconfirmedAcceptedTeamInvoices(redis))
				pending.push(row)
			expect(pending).toEqual([
				{ orderKey: key, order: stored, firstAttempt: first.getTime() },
			])
			// Spawn plain tsx, with no app env or provider credentials.
			// Next augments ProcessEnv to require NODE_ENV in-process. This
			// child intentionally inherits no environment beyond Upstash.
			const env = {
				UPSTASH_REDIS_REST_URL: url,
				UPSTASH_REDIS_REST_TOKEN: 'read-only',
			} as unknown as NodeJS.ProcessEnv
			const runScript = (script: string, ...args: string[]) =>
				exec(
					process.execPath,
					['node_modules/tsx/dist/cli.mjs', `scripts/${script}`, ...args],
					{ env },
				)
			const queue = await runScript('list-unconfirmed-team-invoices.ts')
			expect(JSON.parse(queue.stdout)).toMatchObject({
				orderKey: key,
				status: 'check-stripe-before-invoicing',
				amountCents: 74500,
			})
			expect(queue.stdout).not.toContain(request.billingEmail)
			const diagnostic = await runScript('retry-stuck-team-invoice.ts', key)
			expect(JSON.parse(diagnostic.stdout)).toMatchObject({
				orderKey: key,
				status: 'attempted',
			})
			expect(diagnostic.stdout).not.toContain(request.billingEmail)
			await expect(
				runScript('retry-stuck-team-invoice.ts', key, '--retry'),
			).rejects.toThrow('First reconcile')

			const limits = teamIpLimits(redis)
			const ip = '203.0.113.10'
			for (let i = 0; i < 5; i++) expect(await limits.invoice(ip)).toBe(true)
			expect(await limits.invoice(ip)).toBe(false)
			for (let i = 0; i < 30; i++) expect(await limits.quote(ip)).toBe(true)
			expect(await limits.quote(ip)).toBe(false)
			const secondIp = '203.0.113.11'
			for (let i = 0; i < 30; i++)
				expect(await limits.quote(secondIp)).toBe(true)
			expect(await limits.quote(secondIp)).toBe(false)
			for (let i = 0; i < 5; i++)
				expect(await limits.invoice(secondIp)).toBe(true)
			expect(await limits.invoice(secondIp)).toBe(false)

			const receipt = { kind: 'sent', invoiceId: 'in_test', currency: 'usd', amount: 74500, unitAmount: 14900 } as const
			await storage.accepted.finish(key, receipt, ACCEPTED_TEAM_INVOICE_RETAIN_UNTIL)
			expect(await redis.get(`${key}:accepted`)).toEqual(receipt)
			expect(await redis.get(`${key}:result`)).toBeNull()
			expect(await command('EXPIRETIME', `${key}:accepted`)).toBe(expires)
			expect(await storage.idempotency.get(key)).toEqual({ kind: 'sent' })
			expect(await storage.accepted.putIfAbsent(key, order)).toBe(false)
			expect(await storage.pending.get(fresh)).toBeNull()
			expect(await storage.accepted.findForRecovery(old)).toBeNull()
			const sentDiagnostic = await runScript('retry-stuck-team-invoice.ts', key)
			expect(JSON.parse(sentDiagnostic.stdout)).toMatchObject({ status: 'sent', invoiceId: 'in_test', totalCents: 74500 })
			const confirmed = []
			for await (const row of unconfirmedAcceptedTeamInvoices(redis))
				confirmed.push(row)
			expect(confirmed).toEqual([])
		} finally {
			server.closeAllConnections()
			server.close()
			if (child.pid && child.exitCode === null) {
				child.kill()
				await once(child, 'exit')
			}
			await rm(cwd, { recursive: true, force: true })
		}
	},
	30_000,
)
