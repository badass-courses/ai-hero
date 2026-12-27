import { requireLiveEffect } from '@/lib/preview-effects'
import { env } from '@/env.mjs'

import SlackProvider from '@coursebuilder/core/providers/slack'

import './core-logger'

const live = SlackProvider({
	apiKey: env.SLACK_TOKEN,
	defaultChannelId: env.SLACK_DEFAULT_CHANNEL_ID,
})

export const slackProvider: typeof live = {
	...live,
	async sendNotification(options) {
		requireLiveEffect('Slack posts')
		return live.sendNotification(options)
	},
	async createChannel(options) {
		requireLiveEffect('Slack posts')
		return live.createChannel(options)
	},
	async inviteToChannel(options) {
		requireLiveEffect('Slack posts')
		return live.inviteToChannel(options)
	},
	async postEphemeral(options) {
		requireLiveEffect('Slack posts')
		return live.postEphemeral(options)
	},
}
