'use client'

import * as React from 'react'
import { usePathname } from 'next/navigation'
import { sendFeedbackFromUser } from '@/components/feedback-widget/feedback-actions'
import { PreviewDeploymentContext } from '@/components/preview-deployment-context'
import { FeedbackDialog } from '@/components/feedback-widget/feedback-dialog'
import { MuxPlayerProvider } from '@/hooks/use-mux-player'
import { MDXProvider } from '@mdx-js/react'
import { SessionProvider } from 'next-auth/react'

import { FeedbackProvider } from '@coursebuilder/ui/feedback-widget'

export function Providers({
	children,
	preview,
}: {
	children: React.ReactNode
	preview: boolean
}) {
	const pathname = usePathname()
	const currentUrl = preview
		? pathname
		: `${process.env.NEXT_PUBLIC_URL}${pathname}`

	return (
		<SessionProvider refetchOnWindowFocus={false}>
			<MDXProvider>
				<MuxPlayerProvider>
					<FeedbackProvider
						sendFeedback={async (options) => {
							await sendFeedbackFromUser(options)
						}}
						currentUrl={currentUrl}
						feedbackComponent={<FeedbackDialog />}
					>
						<PreviewDeploymentContext.Provider value={preview}>
							{children}
						</PreviewDeploymentContext.Provider>
					</FeedbackProvider>
				</MuxPlayerProvider>
			</MDXProvider>
		</SessionProvider>
	)
}
