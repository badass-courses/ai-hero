import { NextRequest } from 'next/server'
import {
	activeGlobalRoleAssignments,
	activeGlobalRoles,
} from '@/server/active-global-roles'
import {
	createAppAbility,
	getAbility,
	UserSchema,
	type AppAbility,
	type User,
} from '@/ability'
import { db } from '@/db'
import { deviceAccessToken, personalAccessToken } from '@/db/schema'
import { env } from '@/env.mjs'
import { clientNamesFor } from '@/lib/learner-agent/oauth/client-name'
import { DEVICE_ADMIN_SCOPE, DEVICE_CLI_CLIENT } from './device-token-grant'
import {
	parsePersonalAccessToken,
	PERSONAL_ACCESS_TOKEN_PREFIX,
	verifyPersonalAccessToken,
} from '@/lib/personal-access-tokens'
import { log } from '@/server/logger'
import { redactedErrorMessage } from '@/server/logger-utils'
import {
	buildPersonalAccessTokenAbility,
	isPersonalAccessTokenScope,
} from '@/server/pat-scopes'
import { eq } from 'drizzle-orm'

import {
	DEVICE_TOKEN_TTL_HOURS,
	isDeviceAccessTokenActive,
} from './device-access-token'

export type RequestAuthMethod =
	| 'device-token'
	| 'personal-access-token'
	| 'anonymous'

export type RequestAuth = {
	user: User | null
	ability: AppAbility
	authMethod: RequestAuthMethod
	verifiedPatScopes?: readonly string[]
}

export async function getUserAbilityForRequest(
	request: NextRequest,
): Promise<RequestAuth> {
	const [authScheme, authToken] =
		request.headers.get('Authorization')?.trim().split(/\s+/) ?? []

	if (!authToken) {
		return anonymousAuth()
	}

	if (authToken.startsWith(`${PERSONAL_ACCESS_TOKEN_PREFIX}_`)) {
		if (authScheme?.toLowerCase() !== 'bearer') {
			const parsedToken = parsePersonalAccessToken(authToken)
			await logPersonalAccessTokenVerification({
				publicIdPrefix: parsedToken?.publicId.slice(0, 8) ?? 'unknown',
				scopes: [],
				outcome: 'denied:invalid-scheme',
			})
			return anonymousAuth()
		}
		return authenticatePersonalAccessToken(authToken)
	}

	const deviceToken = await db.query.deviceAccessToken.findFirst({
		where: eq(deviceAccessToken.token, authToken),
		with: {
			verifiedBy: { with: { roles: activeGlobalRoleAssignments } },
		},
	})

	if (!deviceToken) {
		return anonymousAuth()
	}

	const scope = deviceToken.scope?.trim() ?? ''
	if (!scope) return anonymousAuth()
	if (authScheme?.toLowerCase() !== 'bearer') {
		void log.warn('auth.device-token-invalid-scheme', {
			tokenKind: 'device-token',
			scope,
		})
		return anonymousAuth()
	}

	if (!isDeviceAccessTokenActive(deviceToken)) {
		void log.warn('auth.device-token-inactive', {
			tokenKind: 'device-token',
			ttlHours: DEVICE_TOKEN_TTL_HOURS,
		})
		return anonymousAuth()
	}

	const userParsed = UserSchema.safeParse({
		...deviceToken.verifiedBy,
		roles: activeGlobalRoles(deviceToken.verifiedBy.roles),
	})

	if (!userParsed.success) {
		await log.error('auth.ability.parse-failed', {
			error: JSON.stringify(userParsed.error.format()),
		})

		return anonymousAuth()
	}

	const user = userParsed.data
	const ownerAbility = getAbility({ user })
	let ability = ownerAbility

	if (scope === DEVICE_ADMIN_SCOPE) {
		const names = await clientNamesFor(user.id, [authToken])
		if (
			names.get(authToken) !== DEVICE_CLI_CLIENT ||
			!ownerAbility.can('manage', 'all')
		)
			return anonymousAuth()
	} else {
		if (
			scope !== 'analytics:read' ||
			(!ownerAbility.can('view', 'Analytics') &&
				!ownerAbility.can('manage', 'all'))
		) {
			void log.warn('auth.device-token-scope-denied', {
				tokenKind: 'device-token',
				scope,
				userId: user.id,
			})
			return anonymousAuth()
		}

		// Scoped credentials never inherit the owner's admin/content rules.
		ability = createAppAbility([{ action: 'view', subject: 'Analytics' }])
	}

	void log.info('auth.user-authenticated', {
		userId: user.id,
		email: user.email ?? null,
		role: user.roles?.map((r) => r.name).join(',') ?? null,
		scope: scope || null,
	})

	return { user, ability, authMethod: 'device-token' }
}

async function authenticatePersonalAccessToken(
	rawToken: string,
): Promise<RequestAuth> {
	const parsedToken = parsePersonalAccessToken(rawToken)
	const publicIdPrefix = parsedToken?.publicId.slice(0, 8) ?? 'unknown'

	if (!parsedToken) {
		await logPersonalAccessTokenVerification({
			publicIdPrefix,
			scopes: [],
			outcome: 'denied:malformed',
		})
		return anonymousAuth()
	}

	const token = await db.query.personalAccessToken.findFirst({
		where: eq(personalAccessToken.publicId, parsedToken.publicId),
		with: {
			user: { with: { roles: activeGlobalRoleAssignments } },
		},
	})
	const scopes = token?.scopes ?? []
	const hashSecret = env.PERSONAL_ACCESS_TOKEN_SECRET

	if (!hashSecret) {
		await logPersonalAccessTokenVerification({
			publicIdPrefix,
			scopes,
			outcome: 'denied:missing-secret',
		})
		return anonymousAuth()
	}

	if (!token) {
		await logPersonalAccessTokenVerification({
			publicIdPrefix,
			scopes,
			outcome: 'denied:malformed',
		})
		return anonymousAuth()
	}

	const verifiableScope = scopes.find(isPersonalAccessTokenScope)
	if (!verifiableScope) {
		await logPersonalAccessTokenVerification({
			publicIdPrefix,
			scopes,
			outcome: 'denied:missing-scope',
		})
		return anonymousAuth()
	}

	const verification = verifyPersonalAccessToken({
		rawToken,
		record: token,
		requiredScope: verifiableScope,
		hashSecret,
	})

	if (!verification.ok) {
		await logPersonalAccessTokenVerification({
			publicIdPrefix,
			scopes,
			outcome: `denied:${verification.reason}`,
		})
		return anonymousAuth()
	}

	const userParsed = UserSchema.safeParse({
		...token?.user,
		roles: activeGlobalRoles(token.user.roles),
	})

	if (!userParsed.success) {
		await logPersonalAccessTokenVerification({
			publicIdPrefix,
			scopes,
			outcome: 'denied:invalid-user',
		})
		return anonymousAuth()
	}

	void stampPersonalAccessTokenLastUsed(verification.record.id)
	await logPersonalAccessTokenVerification({
		publicIdPrefix,
		scopes,
		outcome: 'accepted',
	})

	return {
		user: userParsed.data,
		ability: buildPersonalAccessTokenAbility(scopes),
		authMethod: 'personal-access-token',
		verifiedPatScopes: verification.record.scopes,
	}
}

function anonymousAuth(): RequestAuth {
	return {
		user: null,
		ability: getAbility(),
		authMethod: 'anonymous',
	}
}

async function stampPersonalAccessTokenLastUsed(id: string) {
	try {
		await db
			.update(personalAccessToken)
			.set({ lastUsedAt: new Date() })
			.where(eq(personalAccessToken.id, id))
	} catch (error) {
		await log.error('auth.personal-access-token.last-used.failed', {
			tokenKind: 'personal-access-token',
			error: redactedErrorMessage(error),
		})
	}
}

async function logPersonalAccessTokenVerification({
	publicIdPrefix,
	scopes,
	outcome,
}: {
	publicIdPrefix: string
	scopes: string[]
	outcome: `denied:${string}` | 'accepted'
}) {
	const data = {
		tokenKind: 'personal-access-token',
		publicIdPrefix: publicIdPrefix.slice(0, 8),
		scopes,
		outcome,
	}

	if (outcome === 'accepted') {
		await log.info('auth.personal-access-token.verify', data)
		return
	}

	await log.warn('auth.personal-access-token.verify', data)
}
