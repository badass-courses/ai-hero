import { PURCHASE_ADDRESS_SWEEP_REQUESTED_EVENT } from '@/inngest/events/purchase-owner'
import { inngest } from '@/inngest/inngest.server'
import {
	addSweepCounts,
	emptySweepCounts,
	readSweepRequest,
	retryFailedFacts,
	SWEEP_CRON_PAGES,
	SWEEP_MIN_AGE_MINUTES,
	SWEEP_REFUSALS,
	SWEEP_REQUESTED_PAGES,
	SWEEP_WINDOW_DAYS,
	sweepModeOf,
	sweepPurchaseAddressPage,
	type SweepCursor,
	type SweepPorts,
	type SweepRequest,
} from '@/lib/subscriber-marketing/purchase-address-sweep'

/**
 * Every 30 minutes, a bounded slice of recent purchases: is the drovr contact
 * at each owner's address told about the purchase and its included grants?
 * See purchase-address-sweep.
 *
 * The cron only counts, unless AIH_PURCHASE_ADDRESS_SWEEP is `send`. It walks
 * the last 90 days with a stored cursor and starts over at the end.
 * The requested event is a repair by hand: it posts with `apply: true` and an
 * explicit range, whatever the cron does, and leaves that cursor alone.
 * `off` stops both. A run that posts tries earlier failures first.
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
			{
				createPurchaseAddressSweepHold,
				createPurchaseAddressSweepMarks,
				createPurchaseAddressSweepRetries,
			},
			{ redis },
			{ deliverResolvedPurchaseEvents, resolveDrovrContacts },
			{ drovrApiKeyForTenant, DROVR_AUTHORITY_TENANT_ID },
			{ resolveDrovrApiBaseUrl },
			{ entitlementEventsEnabled },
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
			import('@/lib/included-product-entitlement-events'),
		])
		const mode = sweepModeOf(env.AIH_PURCHASE_ADDRESS_SWEEP)
		if (mode === 'off') return { status: 'skipped', reason: 'off' }
		const requested = event.name === PURCHASE_ADDRESS_SWEEP_REQUESTED_EVENT
		const request = await step.run('read request', () =>
			requested
				? readSweepRequest(event.data as SweepRequest, Date.now())
				: null,
		)
		if (request && !request.ok) {
			await log.warn('purchase_address_sweep.request_refused', {
				reason: request.reason,
				detail: SWEEP_REFUSALS[request.reason],
			})
			return { status: 'skipped', reason: request.reason }
		}
		const dryRun = request ? request.dryRun : mode !== 'send'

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

		// The live path's own switch: off there means off here.
		const grants = entitlementEventsEnabled(env)
		const holds = createPurchaseAddressSweepHold(redis)
		if (await step.run('check hold', () => holds.held()))
			return { status: 'skipped', reason: 'held' }

		const store = createPurchaseAddressSweepStore(db)
		const start = await step.run('start', async () => {
			const now = Date.now()
			return {
				since:
					request?.since ??
					new Date(now - SWEEP_WINDOW_DAYS * 86_400_000).toISOString(),
				until:
					request?.until ??
					new Date(now - SWEEP_MIN_AGE_MINUTES * 60_000).toISOString(),
				after: request ? null : await store.readCursor(),
			}
		})
		const retries = createPurchaseAddressSweepRetries(redis)
		const ports: SweepPorts = {
			readPage: store.readPage,
			contactOwners: store.contactOwners,
			...createPurchaseAddressSweepMarks(redis),
			...retries,
			sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
			resolve: (emails) =>
				resolveDrovrContacts({ emails, config: { baseUrl, apiKey } }),
			deliver: (events) =>
				deliverResolvedPurchaseEvents({
					events,
					config: { ingestUrl, apiKey },
				}),
		}
		const maxPages = request ? SWEEP_REQUESTED_PAGES : SWEEP_CRON_PAGES
		let after: SweepCursor | null = start.after
		let counts = emptySweepCounts()
		let finished = false
		let stopped: string | undefined
		let retryWaiting: number | null = null
		let crashed: unknown
		try {
			if (!dryRun) {
				const tried = await step.run('retry failed facts', async () => {
					const result = await retryFailedFacts({
						ports,
						since: request ? start.since : new Date(0).toISOString(),
						until: start.until,
						everything: !request,
						grants,
					})
					if (result.stop) await holds.hold(result.stop.holdMs)
					return result
				})
				counts = addSweepCounts(counts, tried.counts)
				stopped = tried.stop?.reason
			}
			for (let page = 1; page <= maxPages && !finished && !stopped; page += 1) {
				const result = await step.run(`sweep page ${page}`, async () => {
					const swept = await sweepPurchaseAddressPage({
						ports,
						after,
						since: start.since,
						until: start.until,
						dryRun,
						grants,
					})
					if (swept.stop) await holds.hold(swept.stop.holdMs)
					if (!request) await store.writeCursor(swept.done ? null : swept.next)
					return swept
				})
				counts = addSweepCounts(counts, result.counts)
				after = result.next
				stopped = result.stop?.reason
				finished = result.done
			}
			retryWaiting = await step.run('count retries', () => retries.waiting())
		} catch (error) {
			// A step out of retries. Its page is counted by no one, so say so
			// before failing: silence would look like a run that never started.
			crashed = error ?? new Error('sweep failed')
		}

		// Counts only: no purchase, contact or address leaves this function.
		const receipt = {
			status: crashed
				? 'error'
				: stopped
					? 'stopped'
					: finished
						? 'finished'
						: 'more',
			...(stopped ? { stopped } : {}),
			trigger: request ? ('requested' as const) : ('cron' as const),
			dryRun,
			grants,
			...counts,
			/** Failed facts still to be tried again. */
			retryWaiting,
		}
		// Conflicts are expected here: drovr's own reconciler repairs them.
		const refused =
			Boolean(crashed) ||
			Boolean(stopped) ||
			counts.rejected + counts.failed > 0
		await step.run('log receipt', async () => {
			await (refused ? log.warn : log.info)(
				'purchase_address_sweep.completed',
				receipt,
			)
		})
		if (crashed) throw crashed
		return receipt
	},
)
