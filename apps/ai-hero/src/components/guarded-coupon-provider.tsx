'use client'

import * as React from 'react'
import Link from 'next/link'
import { deadClaimLink } from '@/lib/claim-link'
import { useSession } from 'next-auth/react'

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
 * code is inactive, expired or used up gets a notice where the claim dialog
 * would have opened.
 * Course Builder asks for the claim's product by id; the server is asked with
 * the link's code instead.
 */
export function GuardedCouponProvider({
	getCouponForCode,
	getProductForCode,
	...props
}: CouponProviderProps) {
	const linkCode = React.useRef<string | null>(null)
	const [deadLink, setDeadLink] =
		React.useState<ReturnType<typeof deadClaimLink>>(null)
	const guardedLookup = React.useMemo(
		() =>
			ignoreEmptyCouponLookup(async (couponCodeOrId) => {
				linkCode.current = couponCodeOrId
				const coupon = await getCouponForCode(couponCodeOrId)
				setDeadLink(deadClaimLink(coupon))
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
			{deadLink && (
				<DeadLinkNotice reason={deadLink} onClose={() => setDeadLink(null)} />
			)}
		</>
	)
}

const notice = (reason: 'inactive' | 'used' | 'full', signedIn: boolean) => {
	const find = signedIn
		? "you'll find it in your courses"
		: 'sign in with the email address you used'
	return {
		inactive: {
			title: 'This link no longer works',
			body: 'If you were expecting to claim a seat with it, please contact support',
		},
		used: {
			title: 'This link has already been used',
			body: `It was good for one person. If that was you, ${find}. If not, please contact support`,
		},
		full: {
			title: 'Every seat on this link has been claimed',
			body: `If one of them is yours, ${find}. If not, ask the person who shared it, or contact support`,
		},
	}[reason]
}

function DeadLinkNotice({
	reason,
	onClose,
}: {
	reason: Parameters<typeof notice>[0]
	onClose: () => void
}) {
	const email = process.env.NEXT_PUBLIC_SUPPORT_EMAIL
	const signedIn = useSession().status === 'authenticated'
	const { title, body } = notice(reason, signedIn)
	return (
		<Dialog open onOpenChange={(next) => !next && onClose()}>
			<DialogContent>
				<DialogTitle>{title}</DialogTitle>
				<DialogDescription>
					{body}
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
					{reason !== 'inactive' && (
						<Button asChild>
							<Link
								href={signedIn ? '/profile#my-courses' : '/login'}
								onClick={onClose}
							>
								{signedIn ? 'My courses' : 'Sign in'}
							</Link>
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}
