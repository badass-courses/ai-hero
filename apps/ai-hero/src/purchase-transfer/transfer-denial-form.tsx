'use client'

import * as React from 'react'

import * as PurchaseTransfer from '@coursebuilder/commerce-next/post-purchase/purchase-transfer'

import { isTransferDenialResult } from './transfer-result'

const DenialContext = React.createContext<string | null>(null)

/** The refusal, shown inline where the transfer form lives. */
export function TransferDenialNotice({
	message,
	className,
}: {
	message: string | null
	className?: string
}) {
	if (!message) return null
	return (
		<p role="alert" className={className ?? 'text-destructive text-sm'}>
			{message}
		</p>
	)
}

export function TransferDenialMessage({ className }: { className?: string }) {
	return (
		<TransferDenialNotice
			message={React.useContext(DenialContext)}
			className={className}
		/>
	)
}

/**
 * Wrap a transfer action so an expected denial (returned as
 * `{ ok: false, message }`) is handed to `onDenial` and still returned.
 * Exported for tests.
 */
export function withDenialMessage<I, R>(
	action: (input: I) => Promise<R>,
	onDenial: (message: string | null) => void,
): (input: I) => Promise<R> {
	return async (input) => {
		onDenial(null)
		const result = await action(input)
		if (isTransferDenialResult(result)) onDenial(result.message)
		return result
	}
}

/**
 * The kit's `Root`, with `initiatePurchaseTransfer` and
 * `cancelPurchaseTransfer` wrapped so an expected denial (returned as
 * `{ ok: false, message }`) is kept in state and shown by
 * `TransferDenialMessage` instead of vanishing. Place the message as a child
 * of this root, in each state block whose action can be refused.
 */
export function TransferDenialRoot({
	initiatePurchaseTransfer,
	cancelPurchaseTransfer,
	children,
	...props
}: React.ComponentProps<typeof PurchaseTransfer.Root>) {
	const [message, setMessage] = React.useState<string | null>(null)

	const initiate = React.useMemo(
		() => withDenialMessage(initiatePurchaseTransfer, setMessage),
		[initiatePurchaseTransfer],
	)
	const cancel = React.useMemo(
		() => withDenialMessage(cancelPurchaseTransfer, setMessage),
		[cancelPurchaseTransfer],
	)

	return (
		<DenialContext.Provider value={message}>
			<PurchaseTransfer.Root
				{...props}
				initiatePurchaseTransfer={initiate}
				cancelPurchaseTransfer={cancel}
			>
				{children}
			</PurchaseTransfer.Root>
		</DenialContext.Provider>
	)
}
