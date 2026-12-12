'use client'

import { useRef } from 'react'
import { MailPlus } from 'lucide-react'

import CopyToClipboard from './copy-to-clipboard'

export default function BossLetterArticle({
	children,
}: {
	children: React.ReactNode
}) {
	// Copy the letter only: not the button label or the decorative icon.
	const letterRef = useRef<HTMLDivElement>(null)

	return (
		<article className="lg:prose-lg prose dark:prose-invert bg-card relative mx-auto w-full max-w-3xl overflow-hidden rounded-lg p-5 shadow ring ring-gray-300/10 sm:p-8">
			<CopyToClipboard
				getContent={() => {
					const letter = letterRef.current
					return letter
						? { plain: letter.innerText, html: letter.innerHTML }
						: null
				}}
			/>
			<MailPlus
				className="text-foreground absolute -left-16 -top-16 size-80 rotate-6 opacity-5"
				aria-hidden
			/>
			<div ref={letterRef} data-letter-body="">
				{children}
			</div>
		</article>
	)
}
