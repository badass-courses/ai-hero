import 'server-only'

import { emailListProvider } from '@/coursebuilder/email-list-provider'
import { kitMirrorWritesEnabled } from '@/lib/kit-mirror-writes'
import { log } from '@/server/logger'

import { isInterestFieldKey, waitlistOffKitEnabled } from './interest-facts'

/** Best-effort Kit projection after a server-confirmed signup for this email. */
export async function projectKitInterestTag(email: string, fieldKey: string) {
	if (
		!isInterestFieldKey(fieldKey) ||
		!kitMirrorWritesEnabled() ||
		waitlistOffKitEnabled()
	)
		return
	try {
		await emailListProvider.tagSubscriber?.({ tag: fieldKey, email })
	} catch {
		// The canonical signup was accepted; a derived tag cannot undo it.
		void log.error('cta.intent.tag.failed', { tagName: fieldKey })
	}
}
