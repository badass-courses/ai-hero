export const DEVICE_LOGIN_EXPIRED_MESSAGE =
	'Your AI Hero login expired. Run `aihero-cli auth login` (or reconnect the MCP) to sign in again.'

/** Analytics device tokens are valid for 90 days from creation. */
export const DEVICE_TOKEN_TTL_HOURS = 90 * 24
const DEVICE_TOKEN_TTL_MS = DEVICE_TOKEN_TTL_HOURS * 60 * 60 * 1000

export type DeviceAccessTokenActivity = {
	revokedAt?: Date | string | null
	expiresAt?: Date | string | null
	createdAt?: Date | string | null
}

/**
 * Shared credential policy for device-access-token consumers.
 * Rows without an explicit expiry retain the legacy createdAt fallback.
 */
export function deviceAccessTokenStatus(
	token: DeviceAccessTokenActivity,
	now = Date.now(),
): 'active' | 'expired' | 'revoked' {
	if (token.revokedAt) return 'revoked'
	if (token.expiresAt) {
		return new Date(token.expiresAt).getTime() > now ? 'active' : 'expired'
	}
	if (token.createdAt) {
		return now - new Date(token.createdAt).getTime() <= DEVICE_TOKEN_TTL_MS
			? 'active'
			: 'expired'
	}
	return 'active'
}

/** Bearer auth must not expose the lifecycle status from a token lookup. */
export function isDeviceAccessTokenActive(
	token: DeviceAccessTokenActivity,
	now = Date.now(),
) {
	return deviceAccessTokenStatus(token, now) === 'active'
}
