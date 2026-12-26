import { beforeEach, describe, expect, it, vi } from 'vitest'

const KEYS = ['made-up-access', 'made-up-refresh', 'made-up-id-token']
const account = {
	userId: 'learner',
	provider: 'discord',
	providerAccountId: '42',
	access_token: KEYS[0],
	refresh_token: KEYS[1],
	id_token: KEYS[2],
}
const user = { id: 'learner', email: 'learner@example.test', name: 'Learner' }
const discordProfile = {
	id: '42',
	username: 'learner',
	email: 'elsewhere@example.test',
	phone: '555',
	verified: true as unknown,
}
const member = { user: { id: '42' }, roles: ['everyone'] }

const mocks = vi.hoisted(() => ({
	accounts: [] as object[],
	bot: vi.fn(),
	addRole: vi.fn(),
	lookupMember: vi.fn(),
}))

/** Like the database: only the columns and relations a query asks for. */
const read = (row: Record<string, unknown> | undefined, related = {}) =>
	vi.fn(
		async (query: {
			columns?: Record<string, boolean>
			with?: Record<string, unknown>
		}) =>
			row && {
				...(query.columns
					? Object.fromEntries(
							Object.keys(query.columns).map((name) => [name, row[name]]),
						)
					: row),
				...Object.fromEntries(
					Object.keys(query.with ?? {}).map((name) => [
						name,
						(related as Record<string, unknown>)[name],
					]),
				),
			},
	)

vi.mock('@/db', () => ({
	db: {
		query: {
			get users() {
				return { findFirst: read(user, { accounts: [account], purchases: [] }) }
			},
			get accounts() {
				return { findFirst: read(mocks.accounts[0] as never) }
			},
			get purchases() {
				return {
					findFirst: read(
						{
							id: 'purchase',
							productId: 'product',
							createdAt: '2026-12-01T00:00:00.000Z',
						},
						{ product: { fields: { slug: 'course' } } },
					),
				}
			},
			entitlementTypes: { findMany: async () => [{ id: 'role-type' }] },
			entitlements: {
				findMany: async () => [{ metadata: { discordRoleId: 'course' } }],
			},
		},
	},
}))
vi.mock('@/env.mjs', () => ({ env: { DISCORD_GUILD_ID: 'guild' } }))
vi.mock('@/config', () => ({ default: {} }))
vi.mock('@/inngest/inngest.server', () => ({
	inngest: {
		createFunction: (_config: unknown, _trigger: unknown, run: unknown) => run,
	},
}))
vi.mock('@/lib/discord-query', () => ({
	fetchAsDiscordBot: mocks.bot,
	fetchJsonAsDiscordBot: async () => member,
}))
vi.mock('@/lib/discord-utils', () => ({
	discordRoleClient: {
		addRole: mocks.addRole,
		lookupMember: mocks.lookupMember,
	},
}))
vi.mock('@/lib/subscriptions', () => ({
	getSubscriptionStatus: async () => ({ hasActiveSubscription: false }),
}))
vi.mock('@/server/logger', () => ({ log: { debug: vi.fn(), info: vi.fn() } }))
vi.mock('@/server/oauth-link-observability', () => ({
	observeOAuthLinkCanary: vi.fn(),
}))
const kit = vi.hoisted(() => () => ({
	getSubscriberByEmail: async () => ({ id: 1 }),
	updateSubscriberFields: vi.fn(),
}))
vi.mock('@/coursebuilder/email-list-provider', () => ({
	emailListProvider: kit(),
}))
vi.mock('@/coursebuilder/tt-convertkit-provider', () => ({
	ttConvertkitProvider: kit(),
}))
vi.mock('@/coursebuilder/crash-course-purchaser-kit-v4', () => ({
	createCrashCoursePurchaserTagger: vi.fn(),
	getRequiredKitV4ApiKey: vi.fn(),
}))

import { addPurchasesConvertkit } from '../convertkit/add-purchased-convertkit'
import { addDiscordRoleWorkflow } from './add-discord-role-workflow'
import { addSubscriptionRoleDiscord } from './add-subscription-discord-role'
import { discordAccountLinked } from './discord-account-linked'

/** Runs a job; `earlier` holds step results from before a release. */
async function run(
	job: unknown,
	event: object,
	earlier: Record<string, unknown> = {},
) {
	const results: Record<string, unknown> = {}
	const answer = await (job as (args: object) => Promise<unknown>)({
		event: { user: { id: user.id }, ...event },
		step: {
			sleep: vi.fn(),
			run: async (id: string, work: () => Promise<unknown>) => {
				const result = id in earlier ? earlier[id] : await work()
				// Results travel as JSON.
				results[id] = JSON.parse(JSON.stringify(result ?? null))
				return results[id]
			},
		},
	})
	return { answer, results, stored: JSON.stringify([results, answer ?? null]) }
}

const linked = {
	data: { account: { provider: 'discord', providerAccountId: '42' } },
}
const jobs: [string, unknown, object, string][] = [
	['a linked account', discordAccountLinked, linked, 'get user'],
	[
		'a course role',
		addDiscordRoleWorkflow,
		{
			name: 'workshop/user-added',
			data: { workshopId: 'w', userId: user.id, discordRoleId: 'course' },
		},
		'get user',
	],
	['a subscription role', addSubscriptionRoleDiscord, { data: {} }, 'get user'],
	[
		'a purchase',
		addPurchasesConvertkit,
		{ data: { purchaseId: 'purchase' } },
		'sync primary convertkit purchase',
	],
]

beforeEach(() => {
	vi.clearAllMocks()
	mocks.accounts = [account]
	mocks.bot.mockImplementation(async () => new Response(null, { status: 201 }))
	mocks.lookupMember.mockResolvedValue({
		kind: 'member',
		discordAccountId: '42',
		roles: [],
	})
	discordProfile.verified = true
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json(discordProfile)),
	)
})

describe('what a job keeps about a linked account', () => {
	it.each(jobs)('keeps no keys for %s', async (_name, job, event) => {
		const { stored } = await run(job, event)
		for (const key of KEYS) expect(stored).not.toContain(key)
	})

	it('keeps from the Discord profile only the id and whether it is verified', async () => {
		for (const [answer, kept] of [
			[true, true],
			[false, false],
			['true', null],
			[undefined, null],
		]) {
			discordProfile.verified = answer
			const { results } = await run(discordAccountLinked, linked)
			expect(results['get discord user with current ownership']).toEqual({
				status: 'allowed',
				value: { id: '42', verified: kept },
			})
		}
	})
})

describe('what a linked account still gets', () => {
	it('joins the server with the key from the database, then gets the role', async () => {
		const { results } = await run(discordAccountLinked, linked)
		expect(fetch).toHaveBeenCalledWith('https://discord.com/api/users/@me', {
			headers: { authorization: `Bearer ${KEYS[0]}` },
		})
		expect(mocks.bot).toHaveBeenCalledWith(
			'guilds/guild/members/42',
			expect.objectContaining({
				method: 'PUT',
				body: JSON.stringify({ access_token: KEYS[0] }),
			}),
		)
		expect(results['add user with current ownership']).toEqual({
			status: 'allowed',
			value: { status: 201 },
		})
		expect(mocks.addRole).toHaveBeenCalledWith('42', 'course')
	})

	it('stops without Discord connected', async () => {
		mocks.accounts = []
		const [, job, event] = jobs[1]!
		expect((await run(job, event)).answer).toBe(
			'No discord account found for user',
		)
		expect(mocks.addRole).not.toHaveBeenCalled()
	})

	// Results as the jobs kept them before: whole rows and the whole profile.
	const whole = { ...user, accounts: [account], purchases: [] }
	it.each([
		[
			'a linked account',
			discordAccountLinked,
			linked,
			{
				'get user': whole,
				'get discord user with current ownership': {
					status: 'allowed',
					value: discordProfile,
				},
				'add user with current ownership': { status: 'allowed', value: {} },
				'check if discord is connected': account,
			},
		],
		[
			'a course role',
			addDiscordRoleWorkflow,
			jobs[1]![2],
			{ 'get user': whole, 'check if discord is connected': account },
		],
	])('finishes %s that was already on its way', async (_n, job, event, was) => {
		await run(job, event, was)
		expect(mocks.addRole).toHaveBeenCalledWith('42', 'course')
	})
})
