import 'server-only'

import { viewerCanManageAll } from '@/ability/viewer-can-manage-all'
import { getServerAuthSession } from '@/server/auth'

export async function assertCanManageAll() {
	const { session, ability } = await getServerAuthSession()
	if (!session?.user || !viewerCanManageAll({ ability })) {
		throw new Error('Unauthorized')
	}
	return session.user
}
