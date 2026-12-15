import 'server-only'

import { log } from '@/server/logger'

import { upsertPostToTypeSense } from '../typesense-query'

/**
 * Index a persisted resource after its creation transaction commits.
 *
 * @param resource - The saved resource to index.
 * @example
 * await executeResourceCreationSideEffects(savedResource)
 */
export async function executeResourceCreationSideEffects(
	resource: Parameters<typeof upsertPostToTypeSense>[0],
) {
	try {
		await upsertPostToTypeSense(resource, 'save')
		await log.info('resource.typesense.indexed', {
			resourceId: resource.id,
			action: 'save',
		})
	} catch (error) {
		void log.error('resource.typesense.index.failed', {
			resourceId: resource.id,
			error: error instanceof Error ? error.message : String(error),
		})
	}
}
