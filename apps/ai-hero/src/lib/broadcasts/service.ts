import { acquireDatabaseConnection } from '@/db/client'
import { archiveStore } from './archive'
import { createBroadcastService } from './drafts'

export const broadcasts = createBroadcastService(
	acquireDatabaseConnection,
	archiveStore,
)
