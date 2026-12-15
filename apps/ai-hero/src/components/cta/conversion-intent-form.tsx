'use client'

import type { ReactElement, ReactNode } from 'react'
import {
	SubscribeToConvertkitForm,
	type SubscribeFormProps,
} from '@/convertkit'
import {
	conversionIntentContract,
	type ConversionIntent,
	type ConversionSurface,
} from '@/lib/cta/conversion-intent'
import type { SubscribeFormResult } from '@/hooks/use-convertkit-form'

type ConversionIntentFormProps = Omit<
	SubscribeFormProps,
	'fields' | 'formId' | 'onSuccess'
> & {
	intent: ConversionIntent
	surface: ConversionSurface
	onSuccess?: (
		subscriber?: SubscribeFormResult,
		email?: string,
	) => void | Promise<void>
	successMessage?: string | ReactElement
	children?: ReactNode
}

/**
 * The only form migrated conversion surfaces render.
 *
 * Presentation props remain local. Marketing state does not: form id, fields,
 * source, and tags all come from the intent contract.
 */
export function ConversionIntentForm({
	intent,
	surface,
	onSuccess,
	...props
}: ConversionIntentFormProps) {
	const contract = conversionIntentContract({ intent, surface })

	return (
		<SubscribeToConvertkitForm
			{...props}
			formId={contract.formId}
			fields={contract.fields}
			onSuccess={onSuccess}
		/>
	)
}
