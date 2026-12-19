const asOf = '2026-12-19T15:00:00.000Z'
const source = 'test click store'
const day = 86_400_000
const daysBefore = (days: number) =>
	new Date(Date.parse(asOf) - days * day).toISOString()

export function drovrReaderFixture(windows = [7, 30, 90]) {
	return {
		asOf,
		tenantId: 'org-aihero',
		coverage: {
			status: 'known',
			coverageStart: '2026-09-25T00:00:00.000Z',
			source,
			asOf,
		},
		windows: windows.map((days) => ({
			days,
			current: {
				status: 'known',
				asOf,
				source,
				readers: days + 5,
				unclassifiedClicks: 2,
				from: daysBefore(days),
				until: asOf,
				partial: days === 90,
			},
			prior: {
				status: 'known',
				asOf,
				source,
				readers: days,
				unclassifiedClicks: 1,
				from: daysBefore(days * 2),
				until: daysBefore(days),
				partial: days === 90,
			},
		})),
	}
}
