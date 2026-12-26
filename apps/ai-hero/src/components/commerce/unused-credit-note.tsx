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

/**
 * For a credit that only works on this product. Once they own it, nothing else
 * takes the credit, so don't promise it for later.
 */
const ONLY_THIS_PRODUCT: typeof WORDS = {
	'does-not-fit': (credit) =>
		`Your ${credit} credit doesn’t fit this price, so we didn’t use it.`,
	'lower-without': (credit) =>
		`This price is lower than with your ${credit} credit, so we didn’t use the credit.`,
	'same-without': (credit) =>
		`Your ${credit} credit wouldn’t lower this price, so we didn’t use it.`,
}

/** Tells a buyer why the price leaves out their credit. */
export function UnusedCreditNote({ className }: { className?: string }) {
	const { formattedPrice, status } = usePricing()
	const credit = formattedPrice?.unusedCredit
	if (!credit || status === 'error') return null
	const words = credit.onlyThisProduct ? ONLY_THIS_PRODUCT : WORDS
	return (
		<p className={cn('text-sm', className)}>
			{words[credit.reason](amountOf(credit))}
		</p>
	)
}
