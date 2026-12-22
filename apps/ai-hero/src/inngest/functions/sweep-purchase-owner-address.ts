import { PURCHASE_ADDRESS_SWEEP_REQUESTED_EVENT } from '@/inngest/events/purchase-owner'
import { inngest } from '@/inngest/inngest.server'
import {
	addSweepCounts,
	emptySweepCounts,
	SWEEP_CRON_PAGES,
	SWEEP_MIN_AGE_MINUTES,
	SWEEP_REQUESTED_PAGES,
	SWEEP_WINDOW_DAYS,
	sweepModeOf,
	sweepPurchaseAddressPage,
	type SweepCursor,
} from '@/lib/subscriber-marketing/purchase-address-sweep'

/**
 * Every 30 minutes, a bounded slice of recent purchases: is the drovr contact
 * at each owner's address told about the purchase and its included grants?
 * See purchase-address-sweep.
 *
 * Counts only, unless AIH_PURCHASE_ADDRESS_SWEEP is `send`; `off` stops it.
 * The cron walks the last 90 days with a stored cursor and starts over at the
 * end. The requested event covers its own range without moving that cursor,
 * and posts only with both `send` and `apply: true`.
 *
 * A 429, a 503 or a run of failures ends the run and holds later ones off.
 */
export const sweepPurchaseOwnerAddress = inngest.createFunction(
	{
		id: 'sweep-purchase-owner-address',
		name: 'Sweep Purchase Owner Addresses',
		retries: 3,
		concurrency: [{ limit: 1 }],
	},
	[
		{ cron: 'TZ=UTC 10,40 * * * *' },
		{ event: PURCHASE_ADDRESS_SWEEP_REQUESTED_EVENT },
	],
	async ({ event, step }) => {
		const [
			{ db },
			{ env },
			{ log },
			{ createPurchaseAddressSweepStore },
			{ createPurchaseAddressSweepHold, createPurchaseAddressSweepMarks },
			{ redis },
			{ deliverResolvedPurchaseEvents, resolveDrovrContacts },
			{ drovrApiKeyForTenant, DROVR_AUTHORITY_TENANT_ID },
			{ resolveDrovrApiBaseUrl },
		] = await Promise.all([
			import('@/db'),
			import('@/env.mjs'),
			import('@/server/logger'),
			import('@/lib/subscriber-marketing/purchase-address-sweep-drizzle'),
			import('@/lib/subscriber-marketing/purchase-address-sweep-marks'),
			import('@/server/redis-client'),
			import('@/lib/subscriber-marketing/drovr-purchase-resolve'),
			import('@/lib/subscriber-marketing/drovr-shadow-emitter'),
			import('@/lib/subscriber-marketing/drovr-unsubscribe-page'),
		])
		const request =
			event.name === PURCHASE_ADDRESS_SWEEP_REQUESTED_EVENT
				? (event.data as {
						apply?: boolean
						since?: string
						until?: string
					})
				: undefined
		const mode = sweepModeOf(env.AIH_PURCHASE_ADDRESS_SWEEP)
		if (mode === 'off') return { status: 'skipped', reason: 'off' }
		const dryRun = mode !== 'send' || (request ? request.apply !== true : false)

		const ingestUrl = env.DROVR_SHADOW_INGEST_URL
		const apiKey = drovrApiKeyForTenant(DROVR_AUTHORITY_TENANT_ID)
		const baseUrl = resolveDrovrApiBaseUrl({
			DROVR_API_BASE_URL: env.DROVR_API_BASE_URL,
			DROVR_SHADOW_INGEST_URL: ingestUrl,
		})
		if (!ingestUrl || !apiKey || !baseUrl) {
			await log.error('purchase_address_sweep.not_configured', {
				missing: 'DROVR_SHADOW_INGEST_URL or DROVR_API_KEY_ORG_AIHERO',
			})
			return { status: 'skipped', reason: 'drovr-not-configured' }
		}

		const holds = createPurchaseAddressSweepHold(redis)
		if (await step.run('check hold', () => holds.held()))
			return { status: 'skipped', reason: 'held' }

		const store = createPurchaseAddressSweepStore(db)
		const start = await step.run('start', async () => {
			const now = Date.now()
			return {
				since: new Date(
					request?.since ?? now - SWEEP_WINDOW_DAYS * 86_400_000,
				).toISOString(),
				until: new Date(
					request?.until ?? now - SWEEP_MIN_AGE_MINUTES * 60_000,
				).toISOString(),
				after: request ? null : await store.readCursor(),
			}
		})
		const maxPages = request ? SWEEP_REQUESTED_PAGES : SWEEP_CRON_PAGES
		let after: SweepCursor | null = start.after
		let counts = emptySweepCounts()
		let finished = false
		let stopped: string | undefined
		for (
			let page = 1;
			page <= maxPages && !finished && !stopped;
			page += 1
		) {
			const result = await step.run(`sweep page ${page}`, async () => {
				const swept = await sweepPurchaseAddressPage({
					ports: {
						readPage: store.readPage,
						contactOwners: store.contactOwners,
						...createPurchaseAddressSweepMarks(redis),
						sleep: (ms) =>
							new Promise<void>((resolve) => setTimeout(resolve, ms)),
						resolve: (emails) =>
							resolveDrovrContacts({ emails, config: { baseUrl, apiKey } }),
						deliver: (events) =>
							deliverResolvedPurchaseEvents({
								events,
								config: { ingestUrl, apiKey },
							}),
					},
					after,
					since: start.since,
					until: start.until,
					dryRun,
				})
				if (swept.stop) await holds.hold(swept.stop.holdMs)
				if (!request) await store.writeCursor(swept.next)
				return swept
			})
			counts = addSweepCounts(counts, result.counts)
			after = result.next
			stopped = result.stop?.reason
			finished = !stopped && result.next === null
		}

		// Counts only: no purchase, contact or address leaves this function.
		const receipt = {
			status: stopped ? 'stopped' : finished ? 'finished' : 'more',
			...(stopped ? { stopped } : {}),
			trigger: request ? ('requested' as const) : ('cron' as const),
			dryRun,
			...counts,
		}
		// Conflicts are expected here: drovr's own reconciler repairs them.
		const refused = Boolean(stopped) || counts.rejected + counts.failed > 0
		await step.run('log receipt', async () => {
			await (refused ? log.warn : log.info)(
				'purchase_address_sweep.completed',
				receipt,
			)
		})
		return receipt
	},
)
