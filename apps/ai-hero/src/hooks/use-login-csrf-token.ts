'use client'

import { useEffect, useRef, useState } from 'react'
import { fetchLoginCsrfToken } from '@/lib/login-csrf'

export function useLoginCsrfToken(
	initialToken: string | undefined,
	enabled: boolean,
) {
	const [browserToken, setBrowserToken] = useState<string>()
	const pending = useRef<Promise<string | undefined> | undefined>(undefined)

	useEffect(() => {
		if (!enabled || initialToken) return
		let mounted = true
		const request = (pending.current ??= fetchLoginCsrfToken())
		void request.then((token) => {
			if (mounted) setBrowserToken(token)
		})
		return () => {
			mounted = false
		}
	}, [enabled, initialToken])

	return { token: initialToken ?? browserToken, pending }
}
