import { requireLiveEffect } from '@/lib/preview-effects'

import { sendServerEmail as liveSendServerEmail } from '@coursebuilder/email/send-server-email'
import { sendAnEmail as liveSendAnEmail } from '@coursebuilder/utils/send-an-email'

// Preview has no mail sink yet. Never use the inherited live credential.
export const sendAnEmail: typeof liveSendAnEmail = async (options) => {
	requireLiveEffect('email')
	return liveSendAnEmail(options)
}

export const sendServerEmail: typeof liveSendServerEmail = async (options) => {
	requireLiveEffect('email')
	return liveSendServerEmail(options)
}
