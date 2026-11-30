'use client'

import * as React from 'react'
import { completeKnownConversionIntent } from '@/lib/cta/conversion-intent-actions'
import type {
	ConversionSurface,
	GenericKnownConversionIntent,
} from '@/lib/cta/conversion-intent'

/**
 * One-click conversion control for a reader whose identity is already known.
 * Falls back through `onNotIdentified` when stale client identity cannot be
 * resolved on the server, so callers can render the ordinary email form.
 */
export function ConversionIntentButton({
	intent,
	surface,
	label,
	pendingLabel = 'Adding you…',
	className,
	onSuccess,
	onNotIdentified,
	onPendingChange,
	inlineSurvey = false,
}: {
	intent: GenericKnownConversionIntent
	surface: ConversionSurface
	label: string
	pendingLabel?: string
	className?: string
	/** Awaited inside the transition, so an async caller's rejection lands in
	 *  the button's error UI instead of becoming an unhandled rejection. */
	onSuccess?: (result: {
		confirmationRequired: boolean
		surveyToken?: string
	}) => void | Promise<void>
	onNotIdentified?: () => void
	onPendingChange?: (pending: boolean) => void
	inlineSurvey?: boolean
}) {
	const [isPending, startTransition] = React.useTransition()
	const [error, setError] = React.useState<string | null>(null)

	return (
		<div className="flex w-full flex-col gap-2">
			<button
				type="button"
				disabled={isPending}
				className={className}
				onClick={() => {
					setError(null)
					onPendingChange?.(true)
					startTransition(async () => {
						try {
							const result = await completeKnownConversionIntent({
								intent,
								surface,
								...(inlineSurvey && { offerSignupSurvey: true as const }),
							})
							if (result.success) {
								await onSuccess?.({
									confirmationRequired: result.confirmationRequired,
									...('surveyToken' in result && result.surveyToken
										? { surveyToken: result.surveyToken }
										: {}),
								})
								return
							}
							if (result.reason === 'not-identified') {
								onNotIdentified?.()
								return
							}
							setError('Something went wrong. Please try again.')
						} catch {
							setError('Something went wrong. Please try again.')
						} finally {
							onPendingChange?.(false)
						}
					})
				}}
			>
				{isPending ? pendingLabel : label}
			</button>
			{error ? <p className="text-destructive text-sm">{error}</p> : null}
		</div>
	)
}
