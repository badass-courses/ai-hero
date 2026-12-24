import { ENROLLMENT_PRODUCT_TYPES } from '@/lib/team-invoice/sale-state'

type EnrollmentDate = string | Date | null | undefined

/** Where a product sits relative to its enrollment window. */
export type EnrollmentPhase = 'before-open' | 'open' | 'closed'

/** A date as an instant. Missing and unparseable dates are both null. */
const instant = (value: EnrollmentDate) => {
	if (!value) return null
	const time = new Date(value).getTime()
	return Number.isNaN(time) ? null : time
}

/**
 * The one reading of `openEnrollment` and `closeEnrollment`, for pages and
 * checkout. Bounds are exclusive: at the exact open instant the window is not
 * open yet, and at the exact close instant it has closed. A missing or
 * unparseable date sets no restriction.
 *
 * @param now - The current instant. Time zones do not matter: dates are instants.
 * @param openEnrollment - `product.fields.openEnrollment`, an ISO string.
 * @param closeEnrollment - `product.fields.closeEnrollment`, an ISO string.
 */
export function enrollmentPhase({
	now,
	openEnrollment,
	closeEnrollment,
}: {
	now: Date
	openEnrollment: EnrollmentDate
	closeEnrollment: EnrollmentDate
}): EnrollmentPhase {
	const closes = instant(closeEnrollment)
	if (closes !== null && now.getTime() >= closes) return 'closed'
	const opens = instant(openEnrollment)
	if (opens !== null && now.getTime() <= opens) return 'before-open'
	return 'open'
}

/**
 * The enrollment phase of a product, by type. Cohorts and live products follow
 * both dates. A self-paced workshop has a window only once it has an open
 * date, as its page reads it. Every other type is always open.
 */
export function productEnrollmentPhase(
	product: {
		type?: string | null
		fields?: {
			openEnrollment?: EnrollmentDate
			closeEnrollment?: EnrollmentDate
		} | null
	},
	now: Date,
): EnrollmentPhase {
	const type = product.type ?? 'self-paced'
	const { openEnrollment, closeEnrollment } = product.fields ?? {}
	const hasWindow =
		ENROLLMENT_PRODUCT_TYPES.has(type) ||
		(type === 'self-paced' && instant(openEnrollment) !== null)
	return hasWindow
		? enrollmentPhase({ now, openEnrollment, closeEnrollment })
		: 'open'
}
