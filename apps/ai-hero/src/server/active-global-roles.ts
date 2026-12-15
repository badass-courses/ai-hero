import type { userRoles } from '@/db/schema'
import { and, eq, isNull } from 'drizzle-orm'

type RoleStatus = { active: boolean; deletedAt: Date | null }

export const activeGlobalRoleAssignments = {
	where: (assignment: Pick<typeof userRoles, 'active' | 'deletedAt'>) =>
		and(eq(assignment.active, true), isNull(assignment.deletedAt)),
	columns: { active: true, deletedAt: true },
	with: { role: true },
} as const

/** Only live assignments to live roles contribute global abilities. */
export function activeGlobalRoles<Role extends RoleStatus>(
	assignments?: readonly (RoleStatus & { role: Role | null })[],
): Role[] {
	return (assignments ?? []).flatMap(({ active, deletedAt, role }) =>
		active === true &&
		deletedAt === null &&
		role?.active === true &&
		role.deletedAt === null
			? [role]
			: [],
	)
}
