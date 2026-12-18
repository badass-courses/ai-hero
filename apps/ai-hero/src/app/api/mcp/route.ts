import type { NextRequest } from 'next/server'
import { getAbility } from '@/ability'
import {
	ANALYTICS_READ_SCOPE,
	PERSONAL_ACCESS_TOKEN_PREFIX,
} from '@/lib/personal-access-tokens'
import { getUserAbilityForRequest } from '@/server/ability-for-request'
import { CONTENT_READ_SCOPE } from '@/server/pat-scopes'
import type { Scope } from './composition'
import { plan } from './plan'
import { handleMcp } from './protocol'

export const maxDuration = 60

async function patGrants(request: NextRequest) {
	const match = /^Bearer\s+(\S+)$/i.exec(
		request.headers.get('authorization') ?? '',
	)
	if (!match?.[1]?.startsWith(PERSONAL_ACCESS_TOKEN_PREFIX + '_')) return null
	const auth = await getUserAbilityForRequest(request)
	if (auth.authMethod !== 'personal-access-token' || !auth.user) return null
	const scopes = new Set<Scope>()
	if (auth.verifiedPatScopes?.includes(ANALYTICS_READ_SCOPE)) {
		scopes.add(ANALYTICS_READ_SCOPE)
		// Drovr's aggregate key carries the tenant owner's unsuppressed view;
		// mount Drovr tools only for an active AI Hero tenant owner with analytics:read.
		if (getAbility({ user: auth.user }).can('manage', 'all'))
			scopes.add('drovr:owner-aggregate')
	}
	if (auth.verifiedPatScopes?.includes(CONTENT_READ_SCOPE))
		scopes.add(CONTENT_READ_SCOPE)
	return scopes
}

export function POST(request: NextRequest) {
	return handleMcp(request, () => patGrants(request), plan)
}
export const GET = POST
export const DELETE = POST
