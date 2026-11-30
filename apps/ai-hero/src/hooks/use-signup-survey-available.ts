'use client'

import { useEffect, useState } from 'react'

import { SIGNUP_SURVEY_PATH } from '@/lib/signup-survey/contract'

/** Resolve eligibility on mount, never as a dependency of a signup. */
export function useSignupSurveyAvailable(eligible: boolean) {
	const [available, setAvailable] = useState(false)
	useEffect(() => {
		if (!eligible) return
		const controller = new AbortController()
		void fetch(SIGNUP_SURVEY_PATH, { signal: controller.signal })
			.then((response) => {
				if (!controller.signal.aborted) setAvailable(response.status === 204)
			})
			.catch(() => undefined)
		return () => controller.abort()
	}, [eligible])
	return eligible && available
}
