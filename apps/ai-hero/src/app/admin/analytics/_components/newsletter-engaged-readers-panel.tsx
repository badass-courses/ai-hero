'use client'

import { useQuery } from '@tanstack/react-query'
import { TYPE } from '@/components/landing/type'
import type { EngagedReaders } from '@/lib/analytics/engaged-readers-contract'

const formatCount = new Intl.NumberFormat('en-US')

function readerLabel(
	section: EngagedReaders['windows'][number]['current'],
	period: 'current' | 'prior',
) {
	if (section.status === 'unknown') return 'Unknown'
	const count = formatCount.format(section.readers)
	return section.partial ? (
		<>
			{count} <span className="text-muted-foreground">
				({period === 'prior' ? 'partial, not comparable' : 'partial'})
			</span>
		</>
	) : (
		count
	)
}

export function NewsletterEngagedReadersPanel() {
	const readers = useQuery({
		queryKey: ['analytics', 'newsletter/engaged-readers'],
		staleTime: 60_000,
		refetchOnWindowFocus: false,
		retry: false,
		queryFn: async ({ signal }) => {
			const response = await fetch(
				'/api/analytics?surface=newsletter%2Fengaged-readers',
				{
					signal,
					cache: 'no-store',
				},
			)
			if (!response.ok) throw new Error('Engaged readers are unavailable.')
			const body: { ok: true; data: EngagedReaders } | { ok: false } =
				await response.json()
			if (!body.ok) throw new Error('Engaged readers are unavailable.')
			return body.data
		},
	})

	return (
		<section
			aria-labelledby="engaged-readers-heading"
			className="bg-card text-card-foreground border-border rounded-lg border p-4"
		>
			<h2 id="engaged-readers-heading" className={TYPE.cardTitle}>
				Engaged newsletter readers
			</h2>
			<p className={`${TYPE.meta} text-muted-foreground mt-2`}>
				Distinct readers who clicked a newsletter link. Kit-era clicks are
				excluded.
			</p>
			{readers.isPending && (
				<p className={`${TYPE.meta} mt-3`} role="status">
					Loading engaged readers…
				</p>
			)}
			{readers.isError && (
				<p className={`${TYPE.meta} mt-3`} role="status">
					Engaged readers are unavailable. No count is known.
				</p>
			)}
			{readers.data && (
				<>
					<table
						aria-labelledby="engaged-readers-heading"
						className={`${TYPE.meta} mt-3 w-full text-left tabular-nums`}
					>
						<thead>
							<tr>
								<th scope="col" className="py-2">
									Window
								</th>
								<th scope="col">Current</th>
								<th scope="col">Prior</th>
							</tr>
						</thead>
						<tbody>
							{readers.data.windows.map(({ days, current, prior }) => (
								<tr key={days} className="border-border border-t">
									<th scope="row" className="py-2">
										{days} days
									</th>
									<td>{readerLabel(current, 'current')}</td>
									<td>{readerLabel(prior, 'prior')}</td>
								</tr>
							))}
						</tbody>
					</table>
					<p className={`${TYPE.meta} text-muted-foreground mt-2`}>
						Partial windows lack full click coverage and aren’t comparable.
						Unknown means no count was reported.
					</p>
				</>
			)}
		</section>
	)
}
