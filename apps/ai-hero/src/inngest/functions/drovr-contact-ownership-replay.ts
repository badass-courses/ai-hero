import { DROVR_CONTACT_OWNERSHIP_REPLAY_EVENT } from '@/inngest/events/drovr'
import { inngest } from '@/inngest/inngest.server'
import { DROVR_SEND_RETRIES } from '@/lib/subscriber-marketing/drovr-outbox'

// Identity links are authoritative immediately. This separately retries the
// marketing mirror so a slow drovr cannot delay a confirmation or login.
export const drovrContactOwnershipReplay = inngest.createFunction(
	{
		id: 'drovr-contact-ownership-replay-v1',
		retries: DROVR_SEND_RETRIES,
		concurrency: [{ limit: 4 }, { limit: 1, key: 'event.data.contactId' }],
	},
	{ event: DROVR_CONTACT_OWNERSHIP_REPLAY_EVENT },
	async ({ event, step }) => {
		return step.run('replay-linked-ownership', async () => {
			const [{ env }, { replayLiveContactOwnership }] = await Promise.all([
				import('@/env.mjs'),
				import('@/lib/subscriber-marketing/contact-ownership-replay-live'),
			])
			const ingestUrl = env.DROVR_SHADOW_INGEST_URL
			const apiKey = env.DROVR_API_KEY_ORG_AIHERO
			if (!ingestUrl || !apiKey)
				throw new Error('Drovr ownership replay is not configured')
			const posted = await replayLiveContactOwnership(
				event.data.contactId,
				{ ingestUrl, apiKey },
				Date.now(),
			)
			return { posted }
		})
	},
)
