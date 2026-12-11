'use client'

import { useState } from 'react'

import { Button } from '@coursebuilder/ui'

export type CopyContent = { plain: string; html: string }

/**
 * Puts both a plain-text and an HTML version on the clipboard, so a paste
 * into a plain field keeps the URL and a paste into a mail client keeps the
 * paragraphs and link. Browsers without `ClipboardItem` get plain text.
 */
export async function copyRichText({ plain, html }: CopyContent) {
	const clipboard = navigator.clipboard
	if (typeof ClipboardItem !== 'undefined' && clipboard?.write) {
		try {
			await clipboard.write([
				new ClipboardItem({
					'text/plain': new Blob([plain], { type: 'text/plain' }),
					'text/html': new Blob([html], { type: 'text/html' }),
				}),
			])
			return
		} catch {
			// Some browsers refuse HTML. Plain text still carries every fact.
		}
	}
	await clipboard.writeText(plain)
}

export default function CopyToClipboard({
	getContent,
	label = 'Copy',
	className = 'absolute right-4 top-4',
}: {
	/** Read at click time, so the copy matches what the page shows now. */
	getContent: () => CopyContent | null
	label?: string
	className?: string
}) {
	const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')

	const copyToClipboard = async () => {
		const content = getContent()
		if (!content) return
		try {
			await copyRichText(content)
			setStatus('copied')
			setTimeout(() => setStatus('idle'), 1200)
		} catch {
			setStatus('failed')
		}
	}

	return (
		<>
			<Button variant="outline" onClick={copyToClipboard} className={className}>
				{status === 'copied' ? 'Copied' : label}
			</Button>
			{status === 'failed' && (
				<p role="alert" className="pt-12">
					Clipboard unavailable. Select the letter below and copy it manually.
				</p>
			)}
		</>
	)
}
