import * as React from 'react'
import { Link, Text } from '@react-email/components'

/**
 * The bulk buyer's invite block: the team invite link to forward, the
 * one-person-per-seat rule, and where to manage seats. Buyer emails only;
 * seat claimers never get this. The buyer of one seat is asked first whether
 * it is for them, unless they have a place already.
 */
export default function TeamInviteSection({
	inviteUrl,
	teamUrl,
	quantity,
	buyerHasPlace = false,
	textStyle,
	linkStyle,
}: {
	inviteUrl?: string
	teamUrl: string
	quantity?: number
	buyerHasPlace?: boolean
	textStyle?: React.CSSProperties
	linkStyle?: React.CSSProperties
}) {
	const teamUrlLabel = teamUrl.replace(/^https?:\/\//, '')
	const supportEmail = process.env.NEXT_PUBLIC_SUPPORT_EMAIL
	if (quantity === 1 && inviteUrl)
		return (
			<>
				{buyerHasPlace ? null : (
					<Text style={textStyle}>
						<strong>Is it for you?</strong>{' '}
						<Link href={inviteUrl} style={linkStyle}>
							Claim it for yourself
						</Link>{' '}
						and you can start right away.
					</Text>
				)}
				<Text style={textStyle}>
					{buyerHasPlace ? (
						'Send this link to the person it is for, so they can claim the seat:'
					) : (
						<>
							<strong>For someone else?</strong> Send them this link so they can
							claim the seat:
						</>
					)}
				</Text>
				<Text style={textStyle}>
					<Link href={inviteUrl} style={linkStyle}>
						{inviteUrl}
					</Link>
				</Text>
				<Text style={textStyle}>
					The seat is for one person. If it needs to move after it's claimed,
					write to{' '}
					<Link href={`mailto:${supportEmail}`} style={linkStyle}>
						{supportEmail}
					</Link>
					. You can see whether it has been claimed at{' '}
					<Link href={teamUrl} style={linkStyle}>
						{teamUrlLabel}
					</Link>
					.
				</Text>
			</>
		)
	return (
		<>
			{inviteUrl ? (
				<>
					<Text style={textStyle}>
						Share this link with your team. Each person signs in through it to
						claim a seat:
					</Text>
					<Text style={textStyle}>
						<Link href={inviteUrl} style={linkStyle}>
							{inviteUrl}
						</Link>
					</Text>
					<Text style={textStyle}>
						Each seat is for one person and can't be moved to someone else
						later. If you're joining too, use the same link to claim your own
						seat.
					</Text>
				</>
			) : (
				<Text style={textStyle}>
					Each seat is for one person and can't be moved to someone else later.
					If you're joining too, claim your own seat from your team page.
				</Text>
			)}
			<Text style={textStyle}>
				You can see who has claimed a seat, and invite a manager, at{' '}
				<Link href={teamUrl} style={linkStyle}>
					{teamUrlLabel}
				</Link>
				.
			</Text>
		</>
	)
}
