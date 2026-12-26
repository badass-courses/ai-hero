import { TYPE } from '@/components/landing/type'
import { SKILLS_COURSE_WAYFINDING } from '@/lib/skills-content'

import { cn } from '@coursebuilder/utils/cn'

import { SkillsCourseRestartButton } from './skills-course-restart-button'

export function SkillsCourseConfirmed({
	source = 'skills_course_confirmed',
	variant,
}: {
	source?: string
	variant: 'just-enrolled' | 'returning'
}) {
	return (
		<div className="bg-primary/10 border-primary/20 flex flex-col items-start gap-3 rounded-[9px] border p-4">
			<p className="text-primary text-sm font-medium">
				{variant === 'just-enrolled' ? (
					<>
						You&rsquo;re in. Lesson one is on its way to your inbox. If it
						doesn&rsquo;t arrive, we&rsquo;ll help you find it.
					</>
				) : (
					<>
						You&rsquo;re already enrolled. If lesson one isn&rsquo;t in your
						inbox, we&rsquo;ll help you find it.
					</>
				)}
			</p>
			<p className={cn(TYPE.metaProse, 'text-foreground/75')}>
				{SKILLS_COURSE_WAYFINDING.location}
			</p>
			<p className={cn(TYPE.metaProse, 'text-foreground/75')}>
				{SKILLS_COURSE_WAYFINDING.progression}
			</p>
			<SkillsCourseRestartButton source={source} />
		</div>
	)
}
