import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
	contact: vi.fn(),
	user: vi.fn(),
	identity: vi.fn(),
	intents: vi.fn(),
	delivery: vi.fn(),
}))
vi.mock('@/db', () => ({
	db: {
		query: {
			contact: { findFirst: mocks.contact },
			users: { findFirst: mocks.user },
			providerIdentity: { findFirst: mocks.identity },
			sideEffectIntent: { findMany: mocks.intents },
		},
	},
}))
vi.mock('./drovr-certificate-completion', () => ({
	readDrovrCertificateCompletion: mocks.delivery,
}))
import {
	checkSkillsWorkflowValuePathCertificateEligibility as check,
	isEmailAddress,
} from './value-path-certificates'
const date = '2026-07-18T12:00:00.000Z'
const email6 = 'ai-hero-skills-workflow.email-6'
const teamEmail6 = 'ai-hero-skills-team-workflow.team-email-6'
beforeEach(() => {
	vi.resetAllMocks()
	mocks.contact.mockResolvedValue({
		id: 'test-contact',
		name: null,
		email: 'learner@example.test',
	})
	mocks.intents.mockResolvedValue([])
	mocks.delivery.mockResolvedValue({ status: 'not-completed' })
})
describe('certificate learner name', () => {
	beforeEach(() => {
		mocks.delivery.mockResolvedValue({
			status: 'completed',
			completedAt: new Date(date),
		})
	})
	it('uses the linked account name over the contact name', async () => {
		mocks.contact.mockResolvedValue({
			id: 'test-contact',
			userId: 'test-user',
			name: 'Riley',
			email: 'learner@example.test',
		})
		mocks.user.mockResolvedValue({ name: '  J. Riley Castine ' })
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			eligible: true,
			learnerName: 'J. Riley Castine',
		})
		expect(mocks.user).toHaveBeenCalledTimes(1)
		expect(mocks.user).toHaveBeenCalledWith(
			expect.objectContaining({ columns: { name: true } }),
		)
	})
	it.each([
		['no linked user', undefined, undefined],
		['a missing user', 'test-user', undefined],
		['a blank account name', 'test-user', { name: '   ' }],
	])('falls back to the contact name with %s', async (_, userId, user) => {
		mocks.contact.mockResolvedValue({
			id: 'test-contact',
			userId,
			name: 'Riley',
			email: 'learner@example.test',
		})
		mocks.user.mockResolvedValue(user)
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			learnerName: 'Riley',
		})
		if (!userId) expect(mocks.user).not.toHaveBeenCalled()
	})
	it('falls back to the email only when no name exists anywhere', async () => {
		mocks.contact.mockResolvedValue({
			id: 'test-contact',
			userId: 'test-user',
			name: null,
			email: 'learner@example.test',
		})
		mocks.user.mockResolvedValue({ name: null })
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			learnerName: 'learner@example.test',
		})
	})
	it('skips an email-valued account name for the contact name', async () => {
		mocks.contact.mockResolvedValue({
			id: 'test-contact',
			userId: 'test-user',
			name: 'Riley',
			email: 'learner@example.test',
		})
		mocks.user.mockResolvedValue({ name: 'other@example.test' })
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			learnerName: 'Riley',
		})
	})
	it('skips a quoted-local-part email account name', async () => {
		mocks.contact.mockResolvedValue({
			id: 'test-contact',
			userId: 'test-user',
			name: 'Riley',
			email: 'learner@example.test',
		})
		mocks.user.mockResolvedValue({ name: '"Riley Castine"@example.test' })
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			learnerName: 'Riley',
		})
	})
	it('skips an email-valued contact name after a blank account name', async () => {
		mocks.contact.mockResolvedValue({
			id: 'test-contact',
			userId: 'test-user',
			name: 'other@example.test',
			email: 'learner@example.test',
		})
		mocks.user.mockResolvedValue({ name: 'J. Riley Castine' })
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			learnerName: 'J. Riley Castine',
		})
		mocks.user.mockResolvedValue({ name: null })
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			learnerName: 'learner@example.test',
		})
	})
	it('falls back to the email when both names are email-valued', async () => {
		mocks.contact.mockResolvedValue({
			id: 'test-contact',
			userId: 'test-user',
			name: 'a@example.test',
			email: 'learner@example.test',
		})
		mocks.user.mockResolvedValue({ name: 'b@example.test' })
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			learnerName: 'learner@example.test',
		})
	})
	it.each([
		['plain', 'learner@example.test', true],
		['quoted local part', '"Riley Castine"@example.test', true],
		['quoted local part with escaped quotes', '"Riley \\"Ace\\" Castine"@example.test', true],
		['quoted local part with escaped backslash', '"a\\\\b"@example.test', true],
		['padded', '  learner@example.test  ', true],
		['IPv6 literal', 'learner@[IPv6:2001:db8::1]', true],
		['IPv4 literal', 'learner@[192.0.2.1]', true],
		['dotless host', 'learner@localhost', false],
		['name with spaced @', 'Riley @ Acme', false],
		['name with space before @domain', 'Riley @Acme.com', false],
		['name with space after @', 'Riley@ Acme.com', false],
		['name with @ and no domain', 'Jo@nne', false],
		['empty', '', false],
	])('isEmailAddress: %s', (_, value, expected) => {
		expect(isEmailAddress(value)).toBe(expected)
	})
	it('keeps a real name that contains @', async () => {
		mocks.contact.mockResolvedValue({
			id: 'test-contact',
			name: 'Riley @ Acme',
			email: 'learner@example.test',
		})
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			learnerName: 'Riley @ Acme',
		})
	})
	it('never puts the email in the name when the account has a name', async () => {
		mocks.contact.mockResolvedValue({
			id: 'test-contact',
			userId: 'test-user',
			name: null,
			email: 'learner@example.test',
		})
		mocks.user.mockResolvedValue({ name: 'J. Riley Castine' })
		const result = await check({ contactId: 'test-contact' })
		expect(result.learnerName).toBe('J. Riley Castine')
		expect(result.learnerName).not.toContain('@')
	})
})
describe('shared certificate eligibility', () => {
	it.each([email6, 'ai-hero-skills-team-workflow.team-email-6'])(
		'preserves canonical and legacy timestamps for %s',
		async (emailResourceId) => {
			for (const canonical of [true, false]) {
				mocks.intents.mockResolvedValue([
					{
						status: 'completed',
						completedAt: canonical ? date : null,
						metadata: {
							emailResourceId,
							completedAt: canonical ? undefined : date,
						},
					},
				])
				expect(await check({ contactId: 'test-contact' })).toMatchObject({
					eligible: true,
					learnerName: 'learner@example.test',
					completedAt: new Date(date),
				})
				expect(mocks.delivery).not.toHaveBeenCalled()
			}
		},
	)
	it('uses email 6 delivery date without legacy intents', async () => {
		mocks.delivery.mockResolvedValue({
			status: 'completed',
			completedAt: new Date(date),
		})
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			eligible: true,
			completedAt: new Date(date),
			learnerName: 'learner@example.test',
		})
		expect(mocks.delivery).toHaveBeenCalledWith('test-contact', email6)
		expect(mocks.delivery).toHaveBeenCalledTimes(1)
	})
	it('grants on a delivered team lesson 7 when individual lesson 7 is not delivered', async () => {
		const teamDate = '2026-11-01T12:00:00.000Z'
		mocks.delivery.mockImplementation(async (_contactId, email) =>
			email === teamEmail6
				? { status: 'completed', completedAt: new Date(teamDate) }
				: { status: 'not-completed' },
		)
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			eligible: true,
			completedAt: new Date(teamDate),
		})
		expect(mocks.delivery.mock.calls).toEqual([
			['test-contact', email6],
			['test-contact', teamEmail6],
		])
	})
	it('keeps not-complete when the team read is unavailable', async () => {
		// drovr answers 400 for team ids until its /email-delivery accepts them.
		mocks.delivery.mockImplementation(async (_contactId, email) =>
			email === teamEmail6
				? { status: 'unavailable' }
				: { status: 'not-completed' },
		)
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			eligible: false,
			reason: 'value-path-not-complete',
		})
	})
	it('does not read the team track when the individual read is unavailable', async () => {
		mocks.delivery.mockResolvedValue({ status: 'unavailable' })
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			eligible: false,
			reason: 'completion-evidence-unavailable',
		})
		expect(mocks.delivery).toHaveBeenCalledTimes(1)
	})
	it.each([
		{
			status: 'pending',
			completedAt: date,
			metadata: { emailResourceId: email6 },
		},
		{
			status: 'failed',
			completedAt: date,
			metadata: { emailResourceId: email6 },
		},
		{
			status: 'completed',
			completedAt: null,
			metadata: { emailResourceId: email6 },
		},
		{
			status: 'completed',
			completedAt: 'bad',
			metadata: { emailResourceId: email6 },
		},
		{
			status: 'completed',
			completedAt: '2999-01-01',
			metadata: { emailResourceId: email6 },
		},
		...[0, 1, 2, 3, 4, 5, 7].map((n) => ({
			status: 'completed',
			completedAt: date,
			metadata: { emailResourceId: `ai-hero-skills-workflow.email-${n}` },
		})),
		{
			status: 'pending',
			metadata: { emailResourceId: 'ai-hero-skills-workflow.email-7' },
		},
	])(
		'does not grant non-terminal or invalid legacy evidence %j',
		async (intent) => {
			mocks.intents.mockResolvedValue([intent])
			expect(await check({ contactId: 'test-contact' })).toMatchObject({
				eligible: false,
				reason: 'value-path-not-complete',
			})
			expect(mocks.delivery.mock.calls).toEqual([
				['test-contact', email6],
				['test-contact', teamEmail6],
			])
		},
	)
	it('does not use subscription or ownership as completion', async () => {
		mocks.contact.mockResolvedValue({
			id: 'test-contact',
			email: 'learner@example.test',
			owner: 'skills',
			subscribed: true,
		})
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			eligible: false,
			reason: 'value-path-not-complete',
		})
	})
	it('distinguishes provider outage from non-completion', async () => {
		mocks.delivery.mockResolvedValue({ status: 'unavailable' })
		expect(await check({ contactId: 'test-contact' })).toMatchObject({
			eligible: false,
			reason: 'completion-evidence-unavailable',
		})
	})
	it('keeps missing contact ineligible without provider lookup', async () => {
		mocks.contact.mockResolvedValue(null)
		expect(await check({ contactId: 'missing' })).toMatchObject({
			eligible: false,
			reason: 'contact-not-found',
		})
		expect(mocks.delivery).not.toHaveBeenCalled()
	})
	it('preserves identity resolution and named learner', async () => {
		mocks.identity.mockResolvedValue({ contactId: 'test-contact' })
		mocks.contact.mockResolvedValue({
			id: 'test-contact',
			name: 'Test Learner',
			email: 'learner@example.test',
		})
		mocks.delivery.mockResolvedValue({
			status: 'completed',
			completedAt: new Date(date),
		})
		expect(await check({ kitSubscriberId: 123 })).toMatchObject({
			eligible: true,
			contactId: 'test-contact',
			learnerName: 'Test Learner',
		})
	})
})
