'use client'

import * as React from 'react'
import { isInactiveClaimLink } from '@/lib/claim-link'

import { CouponProvider as CourseBuilderCouponProvider } from '@coursebuilder/commerce-next/coupons/coupon-context'
import {
	Button,
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from '@coursebuilder/ui'

import { ignoreEmptyCouponLookup } from './coupon-lookup'

type CourseBuilderProps = React.ComponentProps<
	typeof CourseBuilderCouponProvider
>
type CouponProviderProps = Omit<CourseBuilderProps, 'getProduct'> & {
	getProductForCode: (
		code: string,
	) => ReturnType<CourseBuilderProps['getProduct']>
}

/**
 * Preserve Course Builder coupon handling without invoking its server action
 * for the common case where the URL contains no coupon code. A claim link whose
 * code is inactive gets a notice where the claim dialog would have opened.
 * Course Builder asks for the claim's product by id; the server is asked with
 * the link's code instead.
 */
export function GuardedCouponProvider({
	getCouponForCode,
	getProductForCode,
	...props
}: CouponProviderProps) {
	const linkCode = React.useRef<string | null>(null)
	const [inactiveLink, setInactiveLink] = React.useState(false)
	const guardedLookup = React.useMemo(
		() =>
			ignoreEmptyCouponLookup(async (couponCodeOrId) => {
				linkCode.current = couponCodeOrId
				const coupon = await getCouponForCode(couponCodeOrId)
				setInactiveLink(isInactiveClaimLink(coupon))
				return coupon
			}),
		[getCouponForCode],
	)

	return (
		<>
			<CourseBuilderCouponProvider
				{...props}
				getCouponForCode={guardedLookup}
				getProduct={async () =>
					linkCode.current ? getProductForCode(linkCode.current) : null
				}
			/>
			<InactiveLinkNotice
				open={inactiveLink}
				onClose={() => setInactiveLink(false)}
			/>
		</>
	)
}

function InactiveLinkNotice({
	open,
	onClose,
}: {
	open: boolean
	onClose: () => void
}) {
	const email = process.env.NEXT_PUBLIC_SUPPORT_EMAIL
	return (
		<Dialog open={open} onOpenChange={(next) => !next && onClose()}>
			<DialogContent>
				<DialogTitle>This link no longer works</DialogTitle>
				<DialogDescription>
					If you were expecting to claim a seat with it, please contact support
					{email ? (
						<>
							{' '}
							at{' '}
							<a className="underline" href={`mailto:${email}`}>
								{email}
							</a>
						</>
					) : null}
					.
				</DialogDescription>
				<DialogFooter>
					<DialogClose asChild>
						<Button variant="outline">Close</Button>
					</DialogClose>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}
