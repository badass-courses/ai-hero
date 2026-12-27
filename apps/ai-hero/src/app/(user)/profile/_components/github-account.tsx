'use client'

import React from 'react'
import { unstable_rethrow } from 'next/navigation'
import { Icon } from '@/components/brand/icons'
import { disconnectGithub } from '@/lib/github-query'
import { requestGithubAccountLink } from '@/lib/oauth-link-actions'
import { githubLinkMessage } from '@/lib/oauth-link-result'

import { Button } from '@coursebuilder/ui'

/** The GitHub row on the profile: connect, or disconnect. */
export function GithubAccount({
	connected,
	message,
}: {
	connected: boolean
	message?: string | null
}) {
	const [connecting, setConnecting] = React.useState(false)
	const [failed, setFailed] = React.useState(false)

	// The browser can bring this page back as it was left, with the button off.
	React.useEffect(() => {
		const restore = (event: PageTransitionEvent) => {
			if (event.persisted) setConnecting(false)
		}
		window.addEventListener('pageshow', restore)
		return () => window.removeEventListener('pageshow', restore)
	}, [])

	const connect = async () => {
		setConnecting(true)
		setFailed(false)
		try {
			await requestGithubAccountLink()
		} catch (error) {
			unstable_rethrow(error)
			setFailed(true)
			setConnecting(false)
		}
	}

	const shown = failed ? githubLinkMessage('denied') : message

	return (
		<li className="py-3">
			<div className="flex items-center justify-between">
				<h4 className="inline-flex items-center gap-2 font-medium">
					<Icon name="Github" className="h-5 w-5" />
					GitHub
				</h4>
				{connected ? (
					<Button
						type="button"
						variant="secondary"
						size="sm"
						onClick={async () => {
							await disconnectGithub()
							window.location.reload()
						}}
					>
						Disconnect
					</Button>
				) : (
					<Button
						type="button"
						size="sm"
						disabled={connecting}
						onClick={() => void connect()}
					>
						Connect
					</Button>
				)}
			</div>
			{!connected && shown && (
				<p role="status" className="text-muted-foreground mt-2 text-sm">
					{shown}
				</p>
			)}
		</li>
	)
}
