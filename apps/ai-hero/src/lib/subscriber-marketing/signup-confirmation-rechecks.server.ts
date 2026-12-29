import { db } from '@/db'
import { DrizzleCaptureMarketingRepository } from './drizzle-capture-repository'
import {
	CONFIRMATION_TERMINAL_AGE_MS,
	DROVR_CONFIRMATION_RECHECK_KEY,
} from './drovr-confirmation-poll-state'
import { getConfirmationRedis } from './drovr-confirmation-redis.server'
import { SKILLS_NEWSLETTER_CONFIRMED } from './signup-conversion-events'

export const repeatSignupKey = (contactId: string) =>
	`${DROVR_CONFIRMATION_RECHECK_KEY}:repeat:${contactId}`

// Replace the previous schedule atomically. A poll finishing an older attempt
// can only remove or rescore its own member, never the newer signup.
const QUEUE_REPEAT = `
local previous = redis.call('GET', KEYS[2])
if previous and previous > ARGV[1] then return end
if previous then redis.call('ZREM', KEYS[1], 'repeat:' .. previous .. '|' .. ARGV[2]) end
redis.call('SET', KEYS[2], ARGV[1], 'PX', ARGV[4])
redis.call('ZADD', KEYS[1], ARGV[3], 'repeat:' .. ARGV[1] .. '|' .. ARGV[2])
`

/** Metrics only. A manual catch-up starts a fresh window at the supplied time. */
export async function queueConfirmationRechecks(
	contactIds: readonly string[],
	signupAt = new Date(),
	database: Pick<typeof db, 'select' | 'insert'> = db,
) {
	const repository = new DrizzleCaptureMarketingRepository(database)
	for (const contactId of new Set(contactIds)) {
		if (
			await repository.findContactEventBySemanticKey(
				`ai-hero:${SKILLS_NEWSLETTER_CONFIRMED}:${contactId}`,
			)
		)
			continue
		await getConfirmationRedis().eval(
			QUEUE_REPEAT,
			[DROVR_CONFIRMATION_RECHECK_KEY, repeatSignupKey(contactId)],
			[
				signupAt.toISOString(),
				contactId,
				signupAt.getTime(),
				CONFIRMATION_TERMINAL_AGE_MS,
			],
		)
	}
}
