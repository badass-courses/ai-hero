import { unstable_cache } from 'next/cache'
import { env } from '@/env.mjs'

import { SIGNUP_SURVEY_AVAILABILITY_TAG } from './contract'
import { signupSurveyEnabled } from './enabled.server'

const cachedAvailability = unstable_cache(
	signupSurveyEnabled,
	[SIGNUP_SURVEY_AVAILABILITY_TAG],
	{
		tags: [SIGNUP_SURVEY_AVAILABILITY_TAG],
		revalidate: 60,
	},
)

// Host rendering is advisory; writes always check the live flag. Cache only a
// successful read, so Redis does not turn a static route into a request route.
export async function signupSurveyAvailableOnServer() {
	return Boolean(
		env.NEXTAUTH_SECRET && (await cachedAvailability().catch(() => false)),
	)
}
