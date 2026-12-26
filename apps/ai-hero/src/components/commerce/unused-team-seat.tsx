'use client'

import Link from 'next/link'
import { TYPE } from '@/components/landing/type'

import { usePricing } from '@coursebuilder/commerce-next/pricing/pricing-context'
import { cn } from '@coursebuilder/ui/utils/cn'

/** Tells a team owner without a place that they can take one of their seats. */
export function UnusedTeamSeat() {
	const { canUseTeamSeat, isTeamPurchaseActive } = usePricing()
	if (!canUseTeamSeat || isTeamPurchaseActive) return null
	return (
		<p
			role="status"
			className={cn(
				TYPE.metaProse,
				'border-border mb-5 text-pretty rounded-[9px] border px-4 py-3.5 text-left',
			)}
		>
			You have a team seat you haven't used yet. You can take it yourself
			instead of buying again.{' '}
			<Link href="/team" className="font-semibold underline">
				Use my team seat
			</Link>
		</p>
	)
}
