import { z } from 'zod'

export const CRASH_COURSE_TEAM_INVOICE_SOURCE =
	'ai-coding-crash-course-team-invoice'
export const MIN_TEAM_INVOICE_SEATS = 2
export const MAX_TEAM_INVOICE_SEATS = 1000
export const TEAM_INVOICE_SEATS_ERROR =
	'Enter a whole number of seats from 2 to 1,000.'
export const teamInvoiceSeatsSchema = z
	.number()
	.int()
	.min(MIN_TEAM_INVOICE_SEATS)
	.max(MAX_TEAM_INVOICE_SEATS)

export const teamInquirySchema = z.object({
	name: z.string().min(1, 'Name is required'),
	email: z.string().email('Invalid email address'),
	companyName: z.string().min(1, 'Company name is required'),
	teamSize: z.enum(['1-10', '11-50', '51-200', '201+']).optional(),
	invoiceSeatCount: z.number().optional(),
	message: z.string().optional(),
	country: z.string().optional(),
	trainingType: z.enum(['live', 'self-paced']).optional(),
	// Honeypot field - should always be empty
	website: z.string().max(0, 'Invalid submission'),
	// Timestamp validation
	timestamp: z.string(),
})

export const getTeamInquirySchema = (source?: string) =>
	teamInquirySchema.superRefine((values, ctx) => {
		if (
			source === CRASH_COURSE_TEAM_INVOICE_SOURCE &&
			!teamInvoiceSeatsSchema.safeParse(values.invoiceSeatCount).success
		) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['invoiceSeatCount'],
				message: TEAM_INVOICE_SEATS_ERROR,
			})
		}
		if (source !== CRASH_COURSE_TEAM_INVOICE_SOURCE && !values.teamSize) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['teamSize'],
				message: 'Choose a team size',
			})
		}
		if (source !== 'training-partners') return
		if (!values.country?.trim()) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['country'],
				message: 'Country is required',
			})
		}
		if (!values.trainingType) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['trainingType'],
				message: 'Choose a training type',
			})
		}
	})

export type TeamInquiryFormValues = z.infer<typeof teamInquirySchema>

export type TeamInquiryContext = {
	url: string
	source?: string
}
