import { Suspense, type ReactNode } from 'react'
import { signupSurveyAvailableOnServer } from '@/lib/signup-survey/availability.server'

async function Available({
	children,
}: {
	children: (enabled: boolean) => ReactNode
}) {
	return children(await signupSurveyAvailableOnServer())
}

// The page shell never awaits the flag. An unresolved boundary cannot opt in.
export function SignupSurveyAvailability(props: {
	children: (enabled: boolean) => ReactNode
	fallback?: ReactNode
}) {
	return (
		<Suspense fallback={props.fallback ?? null}>
			<Available>{props.children}</Available>
		</Suspense>
	)
}
