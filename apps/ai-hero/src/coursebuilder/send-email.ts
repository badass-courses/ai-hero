import { requireLiveEffect } from '@/lib/preview-effects'
import { log } from '@/server/logger'

import { sendServerEmail as liveSendServerEmail } from '@coursebuilder/email/send-server-email'
import { sendAnEmail as liveSendAnEmail } from '@coursebuilder/utils/send-an-email'

// Preview has no mail sink yet. Never use the inherited live credential.
export async function sendAnEmail<Props>({
	logAs,
	...options
}: Parameters<typeof liveSendAnEmail<Props>>[0] & {
	/** How a refusal is logged. The user is whoever the email is for or from. */
	logAs: { message: string; userId: string | null }
}) {
	requireLiveEffect('email')
	const answer = await liveSendAnEmail(options)
	// Postmark answers a refusal like a send. Its own message can hold the
	// address, so only the code is logged.
	const code: unknown = answer?.ErrorCode
	if (code)
		await Promise.resolve(
			log.error('email.refused', { ...logAs, postmarkErrorCode: code }),
		).catch(() => {})
	return answer
}

export const sendServerEmail: typeof liveSendServerEmail = async (options) => {
	requireLiveEffect('email')
	return liveSendServerEmail(options)
}
