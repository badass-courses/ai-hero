'use server'

import { cache } from 'react'
import { cookies } from 'next/headers'
import {
	mergeSubscriberGateSnapshot,
	parseSubscriberGateSnapshot,
	SUBSCRIBER_GATE_COOKIE,
} from '@/lib/cta/subscriber-gate-cookie'
import { KIT_ATTRIBUTION_COOKIE } from '@/lib/kit-attribution-cookie'
import { SubscriberSchema } from '@/schemas/subscriber'

/** Retains a URL-supplied Kit id for analytics, never as identity. */
export async function setSubscriberIdFromUrl(subscriberId: string) {
	const normalizedSubscriberId = subscriberId.trim().slice(0, 255)
	if (!normalizedSubscriberId) return
	const cookieStore = await cookies()

	cookieStore.set(KIT_ATTRIBUTION_COOKIE, normalizedSubscriberId, {
		secure: process.env.NODE_ENV === 'production',
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		maxAge: 31556952, // 1 year
	})
}

/** Reads a legacy UI snapshot. It is not proof of identity for a write. */
export const getSubscriberFromCookie = cache(async () => {
	const cookieStore = await cookies()
	const cookie = cookieStore?.get('ck_subscriber')?.value
	if (!cookie) return null

	try {
		const subscriber = SubscriberSchema.safeParse(JSON.parse(cookie))
		if (!subscriber.success || !subscriber.data.email_address?.trim())
			return null
		const gate = parseSubscriberGateSnapshot(
			cookieStore.get(SUBSCRIBER_GATE_COOKIE)?.value,
		)
		return SubscriberSchema.parse(
			mergeSubscriberGateSnapshot(subscriber.data, gate),
		)
	} catch {
		return null
	}
})
