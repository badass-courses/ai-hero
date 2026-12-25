import { beforeEach, expect, it, vi } from 'vitest'

import { sendAnEmail } from './send-email'

const mocks = vi.hoisted(() => ({ send: vi.fn(), error: vi.fn() }))
vi.mock('@coursebuilder/utils/send-an-email', () => ({
	sendAnEmail: mocks.send,
}))
vi.mock('@coursebuilder/email/send-server-email', () => ({
	sendServerEmail: vi.fn(),
}))
vi.mock('@/lib/preview-effects', () => ({ requireLiveEffect: vi.fn() }))
vi.mock('@/server/logger', () => ({ log: { error: mocks.error } }))

const refused = {
	ErrorCode: 406,
	Message: 'Inactive recipient: learner@example.test',
}
const email = {
	Component: () => null as never,
	componentProps: {},
	Subject: 'Welcome',
	To: 'learner@example.test',
}
const send = () =>
	sendAnEmail({
		...email,
		logAs: { message: 'workshop-welcome', userId: 'user-1' },
	})

beforeEach(() => {
	mocks.send.mockReset()
	mocks.error.mockReset().mockResolvedValue(undefined)
})

it('logs a refused email without the address', async () => {
	mocks.send.mockResolvedValue(refused)
	expect(await send()).toBe(refused)
	expect(mocks.send).toHaveBeenCalledWith(email)
	expect(mocks.error.mock.calls).toEqual([
		[
			'email.refused',
			{ message: 'workshop-welcome', userId: 'user-1', postmarkErrorCode: 406 },
		],
	])
})

it.each([
	{ ErrorCode: 0, Message: 'OK' },
	{ To: 'skipped@example.test' },
	null,
])('logs nothing for %j', async (answer) => {
	mocks.send.mockResolvedValue(answer)
	expect(await send()).toBe(answer)
	expect(mocks.error).not.toHaveBeenCalled()
})

it('gives the caller the answer when the log is down', async () => {
	mocks.send.mockResolvedValue(refused)
	mocks.error.mockRejectedValue(new Error('offline'))
	expect(await send()).toBe(refused)
})

it('passes on a send that failed', async () => {
	mocks.send.mockRejectedValue(new Error('offline'))
	await expect(send()).rejects.toThrow('offline')
	expect(mocks.error).not.toHaveBeenCalled()
})
