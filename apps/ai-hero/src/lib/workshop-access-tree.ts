import type { ResourceNavigation } from '@/lib/content-navigation'
import { isCrashCoursePreview } from '@/lib/crash-course-preview'
import type { Workshop } from '@/lib/workshops'

import type { ContentResourceResource } from '@coursebuilder/core/schemas'

type AccessEdge<T> = Pick<ContentResourceResource, 'resourceId'> & {
	metadata?: Readonly<Record<string, unknown>> | null
	resource?: T | null
}

type AccessResource = { id: string; type: string }

export type WorkshopAccessBranch = AccessResource & {
	resources: readonly AccessEdge<AccessResource>[]
}

// Only the facts the rules consume. The query still returns full join rows.
export type WorkshopAccessTree = Pick<Workshop, 'id' | 'type'> & {
	fields: Pick<Workshop['fields'], 'startsAt'>
	resources: readonly AccessEdge<WorkshopAccessBranch>[] | null
	resourceProducts?: readonly { productId: string }[] | null
}

const freeLessonTypes = new Set(['lesson', 'exercise', 'post'])

// Use the same public placements for access decisions (fresh tree) and
// anonymous navigation (cached tree). Only a parent lesson grants its solution.
export function publicWorkshopLessonIds(
	workshop?:
		| Pick<WorkshopAccessTree, 'id' | 'resources'>
		| Pick<ResourceNavigation, 'id' | 'resources'>
		| null,
) {
	const ids: string[] = []
	if (!workshop) return ids
	for (const { resource, metadata } of workshop.resources ?? []) {
		if (!resource) continue
		const free = metadata?.tier === 'free'
		if (resource.type === 'section') {
			for (const { resource: child } of resource.resources ?? []) {
				if (!child) continue
				if (
					(free && freeLessonTypes.has(child.type)) ||
					isCrashCoursePreview(workshop.id, child)
				) {
					ids.push(child.id)
				}
			}
		} else if (free && freeLessonTypes.has(resource.type)) {
			ids.push(resource.id)
		}
	}
	return ids
}
