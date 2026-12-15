import type { AppAbility } from '@/ability'

export function viewerCanManageAll(viewer: { ability: Pick<AppAbility, 'can'> }) {
	return viewer.ability.can('manage', 'all')
}
