import { SIGNUP_SURVEY_INLINE } from '@/flags/flag-definitions'
import { getFlagKey } from '@/flags/flag-key'
import { decodeFlagValue } from '@/flags/flags-adapter'
import { redis } from '@/server/redis-client'

export async function signupSurveyEnabled(): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			redis.get(getFlagKey(SIGNUP_SURVEY_INLINE)).then(decodeFlagValue),
			new Promise<boolean>((resolve) => {
				timer = setTimeout(() => resolve(false), 150)
			}),
		])
	} catch {
		return false
	} finally {
		clearTimeout(timer)
	}
}
