import { and, eq, inArray, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { contentResource as resource } from '@/db/schema'

const mediaCapabilityUrl =
	/https?:\/\/[^\s"'<>)]*(?:[?&](?:token|signature|x-amz-signature|x-goog-signature|sig)=|stream\.mux\.com\/)[^\s"'<>)]*/gi

export function redactMediaUrls(value: string) {
	return value.replace(mediaCapabilityUrl, '[private media]')
}

const text = z.string().nullish()
const choices = z.array(z.object({ answer: z.string(), label: text })).nullish()
export const question = z.object({
	question: text,
	type: text,
	choices,
	required: z.boolean().optional(),
})
const redactedRequiredText = z.string().transform(redactMediaUrls)
const redactedText = redactedRequiredText.nullish()
export const redactedQuestion = z.object({
	question: redactedText,
	type: redactedText,
	choices: z
		.array(z.object({ answer: redactedRequiredText, label: redactedText }))
		.nullish(),
	required: z.boolean().optional(),
})

// Free text can identify a respondent even in an aggregate bucket. Only
// publish an answer if it exactly matches an authored choice on that question.
export async function authoredAnswers(questionIds: string[]) {
	const allowed = new Map<string, Set<string>>()
	if (!questionIds.length) return allowed
	const rows = await db.query.contentResource.findMany({
		columns: { id: true, fields: true },
		where: and(
			eq(resource.type, 'question'),
			inArray(resource.id, questionIds),
			isNull(resource.deletedAt),
		),
	})
	for (const row of rows) {
		const definition = question.safeParse(row.fields)
		if (
			definition.success &&
			['multiple-choice', 'multiple-image-choice'].includes(
				definition.data.type ?? '',
			)
		)
			allowed.set(
				row.id,
				new Set(definition.data.choices?.map((choice) => choice.answer)),
			)
	}
	return allowed
}
