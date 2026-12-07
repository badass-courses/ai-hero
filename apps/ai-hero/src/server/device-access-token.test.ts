import {
	DEVICE_TOKEN_TTL_HOURS,
	deviceAccessTokenStatus,
	isDeviceAccessTokenActive,
} from './device-access-token'

const now = Date.parse('2026-01-01T12:00:00Z')
const legacyCutoff = now - DEVICE_TOKEN_TTL_HOURS * 3600_000

it.each([
	[{ expiresAt: new Date(now + 1) }, 'active'],
	[{ expiresAt: new Date(now) }, 'expired'],
	[{ expiresAt: new Date(now - 1), revokedAt: new Date(now - 2) }, 'revoked'],
	[{ createdAt: new Date(legacyCutoff), expiresAt: null }, 'active'],
	[{ createdAt: new Date(legacyCutoff - 1), expiresAt: null }, 'expired'],
	[
		{ createdAt: new Date(legacyCutoff - 1), expiresAt: new Date(now + 1) },
		'active',
	],
	[{}, 'active'],
] as const)(
	'classifies lifecycle %o without changing bearer acceptance',
	(token, status) => {
		expect(deviceAccessTokenStatus(token, now)).toBe(status)
		expect(isDeviceAccessTokenActive(token, now)).toBe(status === 'active')
	},
)
