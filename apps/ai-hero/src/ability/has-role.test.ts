import { expect, it } from 'vitest'
import { hasRole } from './has-role'

it.each([
	[{ name: 'admin', active: false }, false],
	[{ name: 'admin', deletedAt: new Date('2025-06-01T00:00:00Z') }, false],
	[{ name: 'admin', active: true, deletedAt: null }, true],
	[{ name: 'admin' }, true],
] as const)('checks status when present in the role projection: %j', (role, allowed) => {
	expect(hasRole({ user: { roles: [role] }, role: 'admin' })).toBe(allowed)
})
