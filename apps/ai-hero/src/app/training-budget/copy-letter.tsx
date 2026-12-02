'use client'

import { useState } from 'react'
import { TYPE } from '@/components/landing/type'

import { Button } from '@coursebuilder/ui'
import { cn } from '@coursebuilder/utils/cn'

export function CopyLetter({ paragraphs }: { paragraphs: string[] }) {
	const [status, setStatus] = useState('')

	async function copy() {
		try {
			await navigator.clipboard.writeText(paragraphs.join('\n\n'))
			setStatus('Letter copied.')
		} catch {
			setStatus('Could not copy automatically. Select and copy the text below.')
		}
	}

	return (
		<div className="border-input bg-card text-card-foreground min-w-0 rounded-[9px] border">
			<div className="border-border flex flex-wrap items-center gap-3 border-b p-4 sm:px-6">
				<Button type="button" variant="outline" onClick={copy}>
					Copy letter
				</Button>
				<p role="status" className={cn(TYPE.meta, 'text-muted-foreground')}>
					{status}
				</p>
			</div>
			<div className={cn(TYPE.body, 'space-y-4 break-words p-4 sm:p-6')}>
				{paragraphs.map((paragraph) => (
					<p key={paragraph}>{paragraph}</p>
				))}
			</div>
		</div>
	)
}
