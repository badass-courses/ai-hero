import { logger as coreLogger } from '@coursebuilder/core/providers/logger'
import { logger as packageLogger } from '@coursebuilder/utils/logger'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { inngestLogger } from '@/inngest/inngest-logger'

import '@/coursebuilder/core-logger'
import { log, withLogContext } from './logger'
import { maskAddresses } from './mask-addresses'

const ingest = vi.hoisted(() => vi.fn())
vi.mock('@/env.mjs', () => ({ env: { NEXT_PUBLIC_AXIOM_DATASET: 'made-up' } }))
vi.mock('@axiomhq/js', () => ({
	Axiom: class {
		ingest = ingest
	},
}))

let printed: string[]

beforeEach(() => {
	printed = []
	for (const method of ['log', 'debug', 'info', 'warn', 'error'] as const)
		vi.spyOn(console, method).mockImplementation(
			(...args) => void printed.push(args.map(String).join(' ')),
		)
})

afterEach(() => {
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
	ingest.mockReset()
})

/** An address in every place a call can put one. */
const everywhere = () => ({
	userId: 'user-1',
	email: 'first last@example.test',
	user: { id: 'user-2', contact: { email: 'sam@example.test' } },
	error: { message: 'no seat for sam@example.test', code: 'NO_SEAT' },
	recipients: ['sam@example.test', '"Kim" <kim@example.test>'],
	note: "removed sam@example.test from 'the other@example.test'",
	referer: 'https://www.aihero.dev/confirm?to=sam%40example.test&a=1',
	callbackUrl: '/in?next=%2Fa%3Fe%3Dsam%2540example.test',
	byAddress: { 'sam@example.test': true },
	module: '@coursebuilder/core@3.3.1',
	at: new Date(0),
	count: 2,
	missing: null,
	absent: undefined,
})

const cleaned = {
	userId: 'user-1',
	email: 'f***@example.test',
	user: { id: 'user-2', contact: { email: 's***@example.test' } },
	error: { message: 'no seat for s***@example.test', code: 'NO_SEAT' },
	recipients: ['s***@example.test', '"Kim" <k***@example.test>'],
	note: "removed s***@example.test from 't***@example.test'",
	referer: 'https://www.aihero.dev/confirm?to=s***%40example.test&a=1',
	callbackUrl: '/in?next=%2***%2540example.test',
	byAddress: { 's***@example.test': true },
	module: '@coursebuilder/core@3.3.1',
	at: '1970-01-01T00:00:00.000Z',
	count: 2,
	missing: null,
}

const ADDRESS = /(sam|kim|last|other)(@|%(25)*40)example/

describe('log', () => {
	it('masks every address and changes nothing else', async () => {
		const data = everywhere()
		await withLogContext({ path: '/u/sam@example.test' }, () =>
			log.info('seat.removed', data),
		)

		expect(printed).toHaveLength(1)
		expect(printed[0]).not.toMatch(ADDRESS)
		expect(JSON.parse(printed[0]!)).toEqual({
			_time: expect.any(String),
			level: 'info',
			event: 'seat.removed',
			context: { path: '/u/s***@example.test' },
			...cleaned,
		})
		expect(data).toEqual(everywhere())
	})

	it('writes a line without an address as it did', async () => {
		vi.useFakeTimers({ now: 0 })
		const data = { userId: 'user-1', nested: [{ b: 1, a: 'x' }], 2: 'two' }
		await log.warn('plain', data)
		vi.useRealTimers()

		expect(printed).toEqual([
			JSON.stringify({
				_time: '1970-01-01T00:00:00.000Z',
				level: 'warn',
				event: 'plain',
				...data,
			}),
		])
	})

	it('sends Axiom the same line', async () => {
		vi.stubEnv('AXIOM_DIRECT_INGEST', 'true')
		vi.stubEnv('AXIOM_TOKEN', 'made-up')
		await log.error('seat.removed', everywhere())

		const sent = ingest.mock.calls[0]?.[1]
		expect(sent).toMatchObject([{ event: 'seat.removed', ...cleaned }])
		expect(JSON.stringify(sent)).not.toMatch(ADDRESS)
	})

	it('still says so when a line cannot be written', async () => {
		const loop: Record<string, unknown> = { email: 'sam@example.test' }
		loop.self = loop
		await log.info('odd', { loop })

		expect(JSON.parse(printed[0]!)).toEqual({
			_time: expect.any(String),
			level: 'info',
			event: 'odd.console_serialize_failed',
		})
	})
})

describe('the loggers beside it', () => {
	it("masks what our packages' logger writes", () => {
		packageLogger.info('adapter.user.created', everywhere())
		packageLogger.error(new Error('refused sam@example.test'), everywhere())

		expect(printed[0]).toContain(
			`adapter.user.created ${JSON.stringify(cleaned)}`,
		)
		expect(printed[1]).toContain('refused s***@example.test')
		expect(printed.join('\n')).not.toMatch(ADDRESS)
	})

	it("masks what core's own logger writes, debug lines too", () => {
		coreLogger.info('convertkit.tag.created', everywhere())
		coreLogger.debug('convertkit.subscriber.lookup', everywhere())

		expect(printed[0]).toContain('convertkit.tag.created {"userId":"user-1"')
		expect(printed[1]).toContain('convertkit.subscriber.lookup')
		expect(printed[1]).toContain('"userId": "user-1"')
		expect(printed.join('\n')).not.toMatch(ADDRESS)
	})

	it("masks what Inngest's logger writes", () => {
		const error = new Error('refused sam@example.test')
		inngestLogger.info('removed sam@example.test', { count: 2 })
		inngestLogger.error(error)

		expect(printed[0]).toBe('removed s***@example.test { count: 2 }')
		expect(printed[1]).toContain('refused s***@example.test')
		expect(printed[1]).toContain('mask-addresses.test')
		expect(printed.join('\n')).not.toMatch(ADDRESS)
	})
})

describe('maskAddresses', () => {
	it.each([
		'@coursebuilder/core@3.3.1',
		'/node_modules/.pnpm/axios@1.21.1/node_modules/axios',
		"Cannot find module 'left-pad@2.0.0-beta.1'",
		'100% @ home',
		'survey.answer.identity',
		'',
	])('leaves %j alone', (text) => {
		expect(maskAddresses(text)).toBe(text)
	})
})

describe('a very long value', () => {
	const values: Record<string, (long: (text: string) => string) => string> = {
		blanks: (long) => `${long(' ')}x`,
		'line breaks': (long) => `${long('\n')}x`,
		'blanks before an @': (long) => `${long(' ')}@`,
		letters: (long) => long('a'),
		'letters after an @': (long) => `a@${long('a')}`,
		'percent signs': (long) => `${long('%25')}@`,
		'one long percent sign': (long) => `${'a'.repeat(63)}%${long('25')}@`,
		'@ signs': (long) => long('@'),
		'short addresses': (long) => long('a@'),
		'a long domain': (long) => `x@${long('a.')}`,
		'a domain with dashes': (long) => `x@${long('a-')}`,
		quotes: (long) => `${long("'a")}@`,
	}

	it.each(Object.entries(values))(
		'does not hold up the server: %s',
		async (_name, build) => {
			// The shorter one first: a slow pattern fails there within seconds.
			for (const length of [100_000, 1_000_000]) {
				const value = build((text) => text.repeat(length / text.length))
				const data = { email: value, note: value }
				for (const write of [
					() => log.info('long', data),
					() => packageLogger.info('long', data),
					() => coreLogger.info('long', data),
				]) {
					const start = performance.now()
					await write()
					expect(performance.now() - start).toBeLessThan(3000)
				}
			}
			expect(printed).toHaveLength(6)
		},
		60_000,
	)
})
