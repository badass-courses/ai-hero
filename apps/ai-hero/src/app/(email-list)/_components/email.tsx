'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import { readConfirmAddress } from '@/lib/confirm-address'

const unchanging = () => () => {}

export const Email: React.FC = () => {
	const sent = useSearchParams().get('sent')
	const address = React.useSyncExternalStore(
		unchanging,
		() => readConfirmAddress(sent),
		() => null,
	)

	return <strong>{address ?? 'your email address'}</strong>
}
