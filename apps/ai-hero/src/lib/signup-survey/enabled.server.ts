import { SIGNUP_SURVEY_INLINE } from '@/flags/flag-definitions'
import { getFlagKey } from '@/flags/flag-key'
import { decodeFlagValue } from '@/flags/flags-adapter'
import { log } from '@/server/logger'
import { redis } from '@/server/redis-client'

// An unknown flag stays exceptional for write endpoints and durable workers.
export async function signupSurveyEnabled(): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			redis.get(getFlagKey(SIGNUP_SURVEY_INLINE)).then(decodeFlagValue),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					void log.warn('signup-survey.flag.timed_out').catch(() => undefined)
					reject(new Error('Signup survey flag read timed out'))
				}, 150)
			}),
		])
	} finally {
		clearTimeout(timer)
	}
}
