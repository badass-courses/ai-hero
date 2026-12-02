'use client'

import * as React from 'react'
import { WORKSHOP_CTA_BUTTON } from '@/app/(content)/workshops/_components/workshop-cta-button'
import { TYPE } from '@/components/landing/type'
import type { TeamInvoiceResult } from '@/lib/team-invoice/schema'
import { CheckIcon, XCircleIcon } from 'lucide-react'

import { Button } from '@coursebuilder/ui'
import Spinner from '@coursebuilder/ui/primitives/spinner'
import { cn } from '@coursebuilder/ui/utils/cn'

import {
	confirmTeamInvoiceAction,
	recoverTeamInvoiceAction,
} from './team-invoice-actions'
import { teamInvoiceResultMessage } from './team-invoice-form'

/** The one button that turns a confirmed order into a Stripe invoice. */
export function TeamInvoiceConfirm({ token, locked }: { token: string; locked: boolean }) {
	const [result, setResult] = React.useState<TeamInvoiceResult>()
	const [pending, startTransition] = React.useTransition()
	const message = result ? teamInvoiceResultMessage(result) : null

	if (result?.kind === 'expired') return locked ? <TeamInvoiceRecovery token={token} /> : <ExpiredTeamInvoice />

	if (message?.tone === 'success') {
		return (
			<p
				role="status"
				aria-live="polite"
				className={cn(
					TYPE.meta,
					'bg-card flex items-start gap-2 rounded-[9px] border px-5 py-4 font-semibold',
				)}
			>
				<CheckIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
				{message.text}
			</p>
		)
	}

	return (
		<div className="flex flex-col gap-4">
			<Button
				type="button"
				size="lg"
				disabled={pending}
				className={cn(WORKSHOP_CTA_BUTTON, 'w-full')}
				onClick={() =>
					startTransition(async () => {
						setResult(await confirmTeamInvoiceAction(token))
					})
				}
			>
				{pending ? (
					<>
						<Spinner className="w-4" aria-hidden="true" /> Sending...
					</>
				) : (
					'Send the invoice'
				)}
			</Button>
			{message ? (
				<p
					role="alert"
					className="bg-destructive text-destructive-foreground flex items-center gap-2 rounded-md px-5 py-3 font-medium leading-tight"
				>
					<XCircleIcon className="size-5 shrink-0" aria-hidden="true" />
					{message.text}
				</p>
			) : null}
		</div>
	)
}

export function ExpiredTeamInvoice() {
	return <p className={cn(TYPE.meta)}>This link has expired or was already used. Start again from the team page.</p>
}

export function TeamInvoiceRecovery({ token }: { token: string }) {
	const [requested, setRequested] = React.useState(false)
	const [pending, startTransition] = React.useTransition()

	return requested ? (
		<p role="status" className={cn(TYPE.meta)}>
			If we can renew this link, we’ll email a fresh one to the original billing
			address. If it doesn’t arrive, contact support.
		</p>
	) : (
		<div className="flex flex-col gap-4">
			<p className={cn(TYPE.meta)}>
				This link has expired. Request a new one for a year-end sale order, or
				contact support if you need help.
			</p>
			<Button
				type="button"
				size="lg"
				disabled={pending}
				className={cn(WORKSHOP_CTA_BUTTON, 'w-full')}
				onClick={() =>
					startTransition(async () => {
						await recoverTeamInvoiceAction(token)
						setRequested(true)
					})
				}
			>
				{pending ? 'Requesting…' : 'Email me a new link'}
			</Button>
		</div>
	)
}
