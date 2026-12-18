import { Authorize, AuthorizationDenied } from '@rat-stack/capability/authorize'
import type { AnyContract } from '@rat-stack/capability/define'
import { Context, Effect, Layer } from 'effect'
import { plan } from './plan'
import type { Domain } from './reads'

export type Scope = 'analytics:read' | 'content:read' | 'drovr:owner-aggregate'
export type Grants = ReadonlySet<Scope>
export const Caller = Context.Service<Grants>('aihero/PatGrants')
const requirements: Record<Domain, readonly Scope[]> = {
	analytics: ['analytics:read'],
	cms: ['content:read'],
	drovr: ['analytics:read', 'drovr:owner-aggregate'],
	local: ['analytics:read', 'content:read'],
}
export function required(entry: {
	name: string
	capability: { contract: AnyContract }
}) {
	const { contract } = entry.capability
	const domain = entry.name.split('__')[0] as Domain
	if (
		!Object.hasOwn(requirements, domain) ||
		!contract.annotations.readOnly ||
		contract.annotations.destructive ||
		contract.needsApproval ||
		contract.authorization?.policyClass !== 'invoke' ||
		contract.authorization.action !== `aihero:${domain}:${contract.name}`
	)
		throw new Error('Unclassified capability: ' + entry.name)
	return requirements[domain]
}
const policies = [...plan.mcp.entries, ...plan.http.entries].map((entry) => ({
	entry,
	scopes: required(entry),
}))
export function allowed(grants: Grants, surface: 'mcp' | 'http', name: string) {
	return policies.some(
		({ entry, scopes }) =>
			entry.surface === surface &&
			entry.name === name &&
			scopes.every((s) => grants.has(s)),
	)
}

export const authorizer = Authorize.of({
	authorize: Effect.fn('AIHero.authorize')(function* (request) {
		const grants = yield* Effect.serviceOption(Caller)
		const ok =
			grants._tag === 'Some' &&
			request.policyClass === 'invoke' &&
			policies.some(
				({ entry, scopes }) =>
					entry.surface === request.surface &&
					entry.capability.contract.name === request.capabilityName &&
					entry.capability.contract.authorization.action === request.action &&
					scopes.every((s) => grants.value.has(s)),
			)
		if (!ok)
			return yield* AuthorizationDenied.refusal(
				request.capabilityName,
				'forbidden',
			)
	}),
})
export const policy = Layer.succeed(Authorize, authorizer)
