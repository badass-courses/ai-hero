export function hasRole({
	user,
	role,
}: {
	user?: { roles?: readonly { name: string }[] | null } | null
	role: string
}): boolean {
	return user?.roles?.some((assignedRole) => assignedRole.name === role) ?? false
}
