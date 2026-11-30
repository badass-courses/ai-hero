import { env } from '@/env.mjs'
import { SIGNUP_SURVEY_INLINE } from '@/flags/flag-definitions'
import { getFlagKey } from '@/flags/flag-key'
import { decodeFlagValue } from '@/flags/flags-adapter'
import { redis } from '@/server/redis-client'

// An unknown flag stays exceptional for write endpoints and durable workers.
export async function signupSurveyEnabled(): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			redis.get(getFlagKey(SIGNUP_SURVEY_INLINE)).then(decodeFlagValue),
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error('Signup survey flag read timed out')),
					150,
				)
			}),
		])
	} finally {
		clearTimeout(timer)
	}
}

// Host rendering is advisory. A store outage must not hide the signup form.
export async function signupSurveyAvailableOnServer() {
	return Boolean(
		env.NEXTAUTH_SECRET && (await signupSurveyEnabled().catch(() => false)),
	)
}
