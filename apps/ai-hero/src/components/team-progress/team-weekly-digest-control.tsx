'use client'

import { useId, useState } from 'react'
import { TYPE } from '@/components/landing/type'
import type {
	CsvColumnMode,
	WeeklyDigestSubscription,
} from '@ai-hero/team-telemetry'
import useSWR from 'swr'

const endpoint = '/api/team-telemetry/digest'

async function loadSubscriptions(): Promise<WeeklyDigestSubscription[]> {
	const response = await fetch(endpoint, { cache: 'no-store' })
	if (!response.ok) throw new Error('Could not load weekly emails.')
	return (await response.json()).subscriptions
}

export function TeamWeeklyDigestControl({
	teamId,
	productName,
}: {
	teamId: string
	productName: string
}) {
	const description = useId()
	// All managed cards share one request.
	const { data, error, mutate } = useSWR(endpoint, loadSubscriptions)
	const subscription = data?.find((item) => item.teamId === teamId)
	const enabled = subscription?.enabled ?? false
	const mode = subscription?.columnMode ?? 'percent'
	const [saving, setSaving] = useState(false)
	const [status, setStatus] = useState('')
	const [failure, setFailure] = useState('')

	async function save(next: boolean, columnMode: CsvColumnMode) {
		setSaving(true)
		setStatus('')
		setFailure('')
		try {
			const response = await fetch(endpoint, {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					teamId,
					enabled: next,
					columnMode,
					includeBom: subscription?.includeBom ?? false,
				}),
			})
			if (response.status === 400) {
				setFailure('Verify your account email before turning on weekly emails.')
				return
			}
			if (!response.ok) throw new Error()
			await mutate()
			setStatus(
				next ? 'Weekly email settings saved.' : 'Weekly emails turned off.',
			)
		} catch {
			setFailure(
				'Could not confirm your change. Reload the page and try again.',
			)
		} finally {
			setSaving(false)
		}
	}

	return (
		<div className={TYPE.meta}>
			<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
				<label className="inline-flex min-h-11 cursor-pointer items-center gap-2 font-medium">
					<input
						type="checkbox"
						className="focus-visible:ring-ring size-4 focus-visible:ring-2 focus-visible:ring-offset-2"
						aria-describedby={description}
						checked={enabled}
						disabled={!data || saving}
						onChange={(event) => void save(event.target.checked, mode)}
					/>
					Weekly Monday CSV email
					<span className="sr-only"> for {productName}</span>
				</label>
				{enabled && (
					<label className="inline-flex items-center gap-2">
						Columns<span className="sr-only"> for {productName}</span>
						<select
							className="bg-background text-foreground border-input focus-visible:ring-ring min-h-11 rounded-[9px] border px-3 focus-visible:ring-2 focus-visible:ring-offset-2"
							value={mode}
							disabled={saving}
							onChange={(event) => {
								const value = event.target.value
								if (
									value === 'percent' ||
									value === 'ratio' ||
									value === 'both'
								)
									void save(true, value)
							}}
						>
							<option value="percent">Percent</option>
							<option value="ratio">Ratio</option>
							<option value="both">Both</option>
						</select>
					</label>
				)}
			</div>
			<p id={description} className="text-muted-foreground">
				Emails a CSV report to your account email every Monday morning.
			</p>
			<p role="status" className="sr-only">
				{saving ? 'Saving changes.' : status}
			</p>
			{(error || failure) && (
				<p role="alert">
					{failure ||
						'Could not load weekly email settings. Reload the page to try again.'}
				</p>
			)}
		</div>
	)
}
