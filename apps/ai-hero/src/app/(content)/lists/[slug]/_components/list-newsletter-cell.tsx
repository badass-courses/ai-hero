import type { ReactNode } from 'react'

/** The closing cell and its placeholder share the same geometry. */
export function ListNewsletterCell({ children }: { children: ReactNode }) {
	return (
		<div className="bg-muted flex flex-col gap-4 px-[18px] py-16 sm:px-11 md:py-20">
			{children}
		</div>
	)
}
