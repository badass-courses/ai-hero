import { z } from 'zod'

const markdown =
	'Markdown, up to 200000 UTF-8 bytes. Simple HTML from a fixed list of tags is allowed inside it. First name: {{ subscriber.first_name | strip | default: "there" }}.'
const internalLabel = 'Internal label. It never goes out.'
const date = z.iso.datetime()
const version = z.int().positive()
const count = z.int().nonnegative()
const status = z.enum([
	'editing',
	'checking',
	'ready',
	'approved',
	'sending',
	'sent',
	'stopped',
	'discarded',
])
const origin = z.enum(['site', 'kit', 'drovr'])
export const broadcastQuery = z.strictObject({
	status: status.optional(),
	origin: origin.optional(),
	limit: z.coerce.number().int().min(1).max(100).default(25),
	cursor: z.string().min(1).optional(),
})
export const broadcastSummary = z.strictObject({
	id: z.string(),
	kind: z.literal('broadcast'),
	origin,
	status,
	version,
	subject: z.string(),
	preview: z.string(),
	label: z.string(),
	readOnly: z.boolean(),
	scheduledFor: date.nullable(),
	createdAt: date,
	updatedAt: date,
	updatedBy: z.string(),
	audience: z
		.strictObject({ name: z.string(), estimatedPeople: count })
		.nullable(),
	sender: z.strictObject({ name: z.string(), address: z.string() }).nullable(),
	delivery: z.record(z.string(), z.unknown()).nullable(),
	links: z.strictObject({ admin: z.url() }),
})
export const broadcast = broadcastSummary.extend({
	body: z.string(),
	reasons: z.array(
		z.strictObject({
			code: z.string(),
			message: z.string(),
			field: z.enum(['subject', 'preview', 'body', 'label']).optional(),
		}),
	),
})
export const broadcastPage = z.strictObject({
	broadcasts: z.array(broadcastSummary),
	nextCursor: z.string().nullable(),
})
export const versionSummary = z.strictObject({
	version,
	subject: z.string(),
	createdAt: date,
	createdBy: z.string(),
})
export const broadcastVersions = z.strictObject({
	versions: z.array(versionSummary),
})
export const broadcastVersion = versionSummary.extend({
	preview: z.string(),
	body: z.string(),
	label: z.string(),
})
export const broadcastResults = z
	.strictObject({
		sent: count,
		delivered: count.nullable(),
		openedPeople: count.nullable(),
		clickedPeople: count.nullable(),
		unsubscribedPeople: count.nullable(),
		links: z
			.array(z.strictObject({ url: z.string(), clickedPeople: count }))
			.nullable(),
		asOf: date,
	})
	.describe('A null total or link list means unknown, not zero.')

const unicode = z
	.string()
	.refine(
		(value) => !/[\uD800-\uDFFF]/u.test(value),
		'Use complete Unicode characters.',
	)
const characters = (maxLength: number) =>
	unicode
		.refine(
			(value) => Array.from(value).length <= maxLength,
			`Use at most ${maxLength} characters.`,
		)
		.meta({ maxLength })
const line = (maxLength: number) =>
	characters(maxLength)
		.regex(/^[^\r\n\u2028\u2029]*$/)
		.meta({ maxLength })
const label = characters(100)
	.meta({ maxLength: 100, description: internalLabel })
	.optional()
export const broadcastText = z.strictObject({
	subject: line(200),
	preview: line(250).optional(),
	label,
	body: unicode
		.refine(
			(value) => new TextEncoder().encode(value).length <= 200000,
			'Use at most 200000 bytes.',
		)
		.meta({
			maxLength: 200000,
			description: markdown,
		})
		.optional(),
})
export const broadcastCopy = z.strictObject({
	from: z.strictObject({ id: z.string().min(1), version: version.optional() }),
	label,
})
export const broadcastCreate = z.union([broadcastText, broadcastCopy])
export const broadcastEdit = broadcastText
	.partial()
	.extend({ endsApproval: z.boolean().optional().meta({ default: false }) })
	.refine(
		(value) => Object.keys(value).some((key) => key !== 'endsApproval'),
		'Change at least one text field.',
	)
	.meta({ minProperties: 1 })
export const broadcastDiscard = z.strictObject({
	endsApproval: z.enum(['true', 'false']).optional(),
})
export const revision = z
	.string()
	.regex(/^[1-9]\d*$/)
	.pipe(z.coerce.number<string>().int().positive())
	.meta({ type: 'string', pattern: '^[1-9][0-9]*$' })
export const idempotencyKey = z.string().min(1).max(200)

export type Broadcast = z.infer<typeof broadcast>
export type BroadcastSummary = z.infer<typeof broadcastSummary>
export type BroadcastPage = z.infer<typeof broadcastPage>
export type BroadcastQuery = z.infer<typeof broadcastQuery>
export type BroadcastVersion = z.infer<typeof broadcastVersion>
export type VersionSummary = z.infer<typeof versionSummary>
export type BroadcastResults = z.infer<typeof broadcastResults>
