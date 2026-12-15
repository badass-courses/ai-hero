export function hasRole({
	user,
	role,
}: {
	user?: {
		roles?: readonly {
			name: string
			active?: boolean
			deletedAt?: Date | string | null
		}[] | null
	} | null
	role: string
}): boolean {
	// Some callers have only names projected by an already-filtered loader.
	return (
		user?.roles?.some(
			(assignedRole) =>
				assignedRole.name === role &&
				assignedRole.active !== false &&
				assignedRole.deletedAt == null,
		) ?? false
	)
}
