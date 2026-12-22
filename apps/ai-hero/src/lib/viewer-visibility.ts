import { isPubliclyViewable } from '@/lib/public-content-visibility'
import { getServerAuthSession } from '@/server/auth'
import { subject } from '@casl/ability'

import type { ContentResource } from '@coursebuilder/core/schemas'

/**
 * The resource when this viewer may see it, otherwise null. Hidden resources
 * stay visible to people who can edit that record. Reads the session only for
 * hidden resources, so it can't be used from a static page.
 */
export async function visibleToViewer<T extends ContentResource>(
	resource: T | null,
): Promise<T | null> {
	if (!resource || isPubliclyViewable(resource)) return resource
	const { ability } = await getServerAuthSession()
	return ability.can('update', subject('Content', resource)) ? resource : null
}
