'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import { readConfirmAddress } from '@/lib/confirm-address'

const unchanging = () => () => {}

export const Email: React.FC = () => {
	const searchParams = useSearchParams()
	const sent = searchParams.get('sent')
	const address = React.useSyncExternalStore(
		unchanging,
		() => readConfirmAddress(sent),
		() => null,
	)

	// Links from before the address moved into the tab still carry it.
	return (
		<strong>
			{address ?? (searchParams.get('email') || 'your email address')}
		</strong>
	)
}
