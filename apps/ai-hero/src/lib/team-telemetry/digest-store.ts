import 'server-only'

import { redis } from '@/server/redis-client'
import { WeeklyDigestSubscription } from '@ai-hero/team-telemetry'
import { Schema } from 'effect'

export interface WeeklyDigestStore {
	listAll(): Promise<WeeklyDigestSubscription[]>
	listForUser(
		userId: string,
		teamIds: readonly string[],
	): Promise<WeeklyDigestSubscription[]>
	upsert(subscription: WeeklyDigestSubscription): Promise<void>
	remove(teamId: string, userId: string): Promise<void>
	claimWeekSend(
		weekKey: string,
		teamId: string,
		userId: string,
		claimToken: string,
	): Promise<boolean>
	releaseWeekSend(
		weekKey: string,
		teamId: string,
		userId: string,
		claimToken: string,
	): Promise<void>
}

const subscriptions = 'team-telemetry:weekly-digest:subscriptions:v1'
const field = (teamId: string, userId: string) => `${teamId}:${userId}`
const receipt = (weekKey: string, teamId: string, userId: string) =>
	`team-telemetry:weekly-digest:sent:v1:${weekKey}:${field(teamId, userId)}`

const decode = Schema.decodeUnknownOption(WeeklyDigestSubscription)

// Upstash parses JSON hash values. Reject malformed or misplaced entries.
function entries(hash: Record<string, unknown> | null) {
	return Object.entries(hash ?? {}).flatMap(([key, value]) => {
		const sub = decode(value)
		if (
			sub._tag === 'None' ||
			key !== field(sub.value.teamId, sub.value.userId)
		)
			return []
		return [sub.value]
	})
}

const CLAIM_TTL_SECONDS = 1209600

// Atomic claim with idempotent owner recovery so a retried Redis request after
// a dropped response recovers its own claim without opening the door to others.
const CLAIM_WEEK_SEND_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if not current then
  redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2]))
  return 1
end
if current == ARGV[1] then
  return 1
end
return 0
`

const RELEASE_WEEK_SEND_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`

export const weeklyDigestStore: WeeklyDigestStore = {
	async listAll() {
		return entries(await redis.hgetall(subscriptions))
	},
	async listForUser(userId, teamIds) {
		if (!teamIds.length) return []
		const fields = teamIds.map((teamId) => field(teamId, userId))
		return entries(await redis.hmget(subscriptions, ...fields)).filter(
			(sub) => sub.userId === userId && teamIds.includes(sub.teamId),
		)
	},
	async upsert(subscription) {
		const sub = decode(subscription)
		if (sub._tag === 'None') throw new Error('Invalid digest subscription')
		await redis.hset(subscriptions, {
			[field(sub.value.teamId, sub.value.userId)]: JSON.stringify(sub.value),
		})
	},
	async remove(teamId, userId) {
		await redis.hdel(subscriptions, field(teamId, userId))
	},
	async claimWeekSend(weekKey, teamId, userId, claimToken) {
		const claimed = await redis.eval(
			CLAIM_WEEK_SEND_SCRIPT,
			[receipt(weekKey, teamId, userId)],
			[claimToken, String(CLAIM_TTL_SECONDS)],
		)
		return claimed === 1 || claimed === '1'
	},
	async releaseWeekSend(weekKey, teamId, userId, claimToken) {
		await redis.eval(
			RELEASE_WEEK_SEND_SCRIPT,
			[receipt(weekKey, teamId, userId)],
			[claimToken],
		)
	},
}
