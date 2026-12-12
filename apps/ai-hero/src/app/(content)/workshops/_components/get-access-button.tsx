'use client'

import { use } from 'react'
import Link from 'next/link'

import type { ContentResource } from '@coursebuilder/core/schemas'
import { Button } from '@coursebuilder/ui'
import type { AbilityForResource } from '@coursebuilder/utils/current-ability-rules'
import { getResourcePath } from '@coursebuilder/utils/resource-paths'

export default function GetAccessButton({
	moduleSlug,
	previewCourseHref,
	abilityLoader,
	className,
}: {
	moduleSlug: string
	previewCourseHref?: string
	abilityLoader: Promise<
		Omit<AbilityForResource, 'canView'> & {
			canViewWorkshop: boolean
			canViewLesson: boolean
			isPendingOpenAccess: boolean
		}
	>
	className?: string
}) {
	const ability = use(abilityLoader)
	const canView = ability.canViewWorkshop
	if (canView) return null

	return (
		<Button asChild className={className}>
			{/* data-get-access lets the lesson-controls row detect this growing
			    button and drop the adjacent double border (see LessonControls). */}
			<Link
				data-get-access=""
				href={
					previewCourseHref ?? getResourcePath('workshop', moduleSlug, 'view')
				}
			>
				{previewCourseHref ? (
					<>
						<span className="sm:hidden">Get course</span>
						<span className="hidden sm:inline">Get the full Crash Course</span>
					</>
				) : (
					'Get Full Access'
				)}
			</Link>
		</Button>
	)
}
