import { describe, expect, it } from 'vitest'

import { UserSchema } from './index'

const expiresAt = new Date('2035-02-03T04:05:06.123Z')

function sessionUser(expires?: unknown) {
	return {
		id: 'synthetic-viewer',
		entitlements: [{ type: 'cohort-type', expires, metadata: {} }],
	}
}

const parseSessionUser = UserSchema.nullish()

describe('UserSchema session entitlement expiry', () => {
	it('restores the Date from the JSON session response', async () => {
		const response = Response.json({ user: sessionUser(expiresAt) })
		const session = await response.json()

		expect(session.user.entitlements[0].expires).toBe(expiresAt.toISOString())
		const user = parseSessionUser.parse(session.user)
		expect(user?.entitlements?.[0]?.expires).toEqual(expiresAt)
	})

	it.each([expiresAt, null, undefined])('preserves %s', (expires) => {
		const user = parseSessionUser.parse(sessionUser(expires))
		expect(user?.entitlements?.[0]?.expires).toEqual(expires)
	})

	it.each(['not a date', '2035-02-03', 0, true])('rejects %s', (expires) => {
		const result = parseSessionUser.safeParse(sessionUser(expires))

		expect(result.error?.issues[0]?.path).toEqual(['entitlements', 0, 'expires'])
	})
})
