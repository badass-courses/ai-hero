'use client'

import type { FormattedPrice } from '@coursebuilder/commerce/types'
import { formatUsd } from '@coursebuilder/commerce/format-usd'
import { usePricing } from '@coursebuilder/commerce-next/pricing/pricing-context'
import { cn } from '@coursebuilder/ui/utils/cn'

type UnusedCredit = NonNullable<FormattedPrice['unusedCredit']>

const amountOf = ({ amount, discountType }: UnusedCredit) => {
	if (discountType === 'percentage')
		return `${Number((amount * 100).toFixed(2))}%`
	const { dollars, cents } = formatUsd(amount)
	return cents === '00' ? dollars : `${dollars}.${cents}`
}

const WORDS: Record<UnusedCredit['reason'], (credit: string) => string> = {
	'does-not-fit': (credit) =>
		`Your ${credit} credit doesn’t fit this price. It stays on your account.`,
	'lower-without': (credit) =>
		`This price is lower than with your ${credit} credit. The credit stays on your account.`,
	'same-without': (credit) =>
		`Your ${credit} credit wouldn’t lower this price. It stays on your account.`,
}

/** Tells a buyer that a credit the price leaves out is still theirs. */
export function UnusedCreditNote({ className }: { className?: string }) {
	const { formattedPrice, status } = usePricing()
	const credit = formattedPrice?.unusedCredit
	if (!credit || status === 'error') return null
	return (
		<p className={cn('text-sm', className)}>
			{WORDS[credit.reason](amountOf(credit))}
		</p>
	)
}
