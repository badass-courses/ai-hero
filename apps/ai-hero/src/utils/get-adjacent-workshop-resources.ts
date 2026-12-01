import type { ResourceNavigation } from '@/lib/content-navigation'
import { flattenNavigationResources } from '@/lib/content-navigation'

import type { ContentResource } from '@coursebuilder/core/schemas'

/**
 * Flattens all navigation resources, including nested solutions,
 * and returns the next and previous resources relative to the current one.
 */
export function getAdjacentWorkshopResources(
	navigation: ResourceNavigation | null,
	currentResourceId: string,
): {
	nextResource: ContentResource | null
	prevResource: ContentResource | null
	isSolutionNext: boolean
} {
	const defaultReturn = {
		nextResource: null,
		prevResource: null,
		isSolutionNext: false,
	}
	if (!navigation?.resources) {
		return defaultReturn
	}

	// Use the shared flattenNavigationResources helper
	const flattenedNavResources = flattenNavigationResources(navigation)

	// Find the index of the current resource
	const navIndex = flattenedNavResources.findIndex(
		(resource) => resource.id === currentResourceId,
	)

	if (navIndex === -1) {
		return defaultReturn // Resource not found
	}

	// Get the next and previous resources (if any)
	// A Problem's own Solution always comes next, whatever sits after it in
	// the flattened order.
	const current = flattenedNavResources[navIndex]
	const ownSolution =
		current?.type === 'lesson'
			? current.resources?.find((child) => child.resource?.type === 'solution')
					?.resource
			: undefined
	const ownSolutionInList = ownSolution
		? flattenedNavResources.find((r) => r.id === ownSolution.id)
		: undefined
	const nextResource =
		ownSolutionInList || flattenedNavResources[navIndex + 1] || null
	const prevResource = flattenedNavResources[navIndex - 1] || null

	return {
		nextResource,
		prevResource,
		isSolutionNext: nextResource?.type === 'solution',
	}
}
