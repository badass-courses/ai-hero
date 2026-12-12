'use client'

import { useEffect, useState } from 'react'

import CopyToClipboard from './copy-to-clipboard'
import {
	letterHtml,
	letterPlainText,
	type LetterBlock,
} from './crash-course-offer'

// setTimeout overflows past about 24.8 days and would fire at once.
const MAX_TIMEOUT_MS = 2_147_483_647

/**
 * The one-seat letter, first on the page because most readers are asking
 * for themselves. It shows the sale wording until the sale's exclusive close,
 * then switches to the standard wording, so a tab left open past midnight
 * never copies an expired price or deadline.
 */
export function SoloLetter({
	sale,
	standard,
	saleEndsAt,
}: {
	sale: LetterBlock[] | null
	standard: LetterBlock[]
	saleEndsAt: string | null
}) {
	const endsAtMs = saleEndsAt ? Date.parse(saleEndsAt) : NaN
	const [expired, setExpired] = useState(false)

	useEffect(() => {
		if (!sale || !Number.isFinite(endsAtMs)) return
		const remaining = endsAtMs - Date.now()
		if (remaining <= 0) {
			setExpired(true)
			return
		}
		if (remaining > MAX_TIMEOUT_MS) return
		const timer = setTimeout(() => setExpired(true), remaining)
		return () => clearTimeout(timer)
	}, [sale, endsAtMs])

	const saleIsOver = () =>
		expired || (Number.isFinite(endsAtMs) && Date.now() >= endsAtMs)
	const blocks = sale && !expired ? sale : standard

	return (
		<article
			aria-labelledby="solo-letter-heading"
			data-solo-letter=""
			className="lg:prose-lg prose dark:prose-invert bg-card relative mx-auto w-full max-w-3xl overflow-hidden rounded-lg p-5 shadow ring ring-border sm:p-8"
		>
			<CopyToClipboard
				label="Copy letter"
				getContent={() => {
					// Decide at click time too: the timer can lag a sleeping tab.
					const current = sale && !saleIsOver() ? sale : standard
					return {
						plain: letterPlainText(current),
						html: letterHtml(current),
					}
				}}
			/>
			<h3 id="solo-letter-heading" className="mt-0 pr-28">
				Asking for one seat
			</h3>
			<div data-letter-body="">
				{blocks.map((block, index) =>
					block.kind === 'text' ? (
						<p key={index}>{block.text}</p>
					) : (
						<p key={index}>
							<a href={block.href}>{block.label}</a>
						</p>
					),
				)}
			</div>
		</article>
	)
}
