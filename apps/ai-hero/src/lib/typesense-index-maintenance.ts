import { z } from 'zod'

import { TypesenseResourceSchema } from './typesense'

import {
	canReturnDescription,
	isPublicPublished,
	PublicMetadataDocumentSchema,
	StoredContentAssetsSchema,
	toPublicMetadataDocument,
} from './typesense-public-index'

const IndexedIdentity = z.object({
	id: z.string().min(1),
	type: z.string().optional(),
	state: z.string().optional(),
	visibility: z.string().optional(),
})

export type SourceMetadata = {
	id: string
	type: string
	postType: string | null
	state: string | null
	visibility: string | null
	title: string | null
	slug: string | null
	summary: string | null
	body: string | null
}

type PlanEntry =
	| { action: 'delete'; id: string }
	| {
			action: 'public-description' | 'metadata'
			document: Record<string, unknown> & { id: string; search_body: string }
	  }

function isGeneratedDictionary({ id, type }: z.infer<typeof IndexedIdentity>) {
	return (
		(type === 'dictionary' && id === 'ai-coding-dictionary') ||
		(type === 'dictionary-entry' && id.startsWith('ai-coding-dictionary:'))
	)
}

function allowsDescription(
	identity: z.infer<typeof IndexedIdentity>,
	source?: SourceMetadata,
) {
	return Boolean(
		identity.type &&
		(source
			? canReturnDescription(
					identity.type,
					source.type,
					source.postType || source.type,
				)
			: isGeneratedDictionary(identity)),
	)
}

export function countUnexpectedStoredFields(
	documents: Record<string, unknown>[],
	sources: ReadonlyMap<string, SourceMetadata>,
) {
	const counts = new Map<string, number>()
	for (const doc of documents) {
		const identity = IndexedIdentity.parse(doc)
		const allowDescription = allowsDescription(identity, sources.get(identity.id))
		const allowed = allowDescription
			? TypesenseResourceSchema.shape
			: PublicMetadataDocumentSchema.shape
		for (const field of Object.keys(doc)) {
			if (!allowDescription && field === 'description' && doc[field] === '')
				continue
			if (
				!Object.hasOwn(allowed, field) &&
				!Object.hasOwn(StoredContentAssetsSchema.shape, field)
			)
				counts.set(field, (counts.get(field) ?? 0) + 1)
		}
	}
	return Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b)))
}

export function planIndexMaintenance(
	documents: Record<string, unknown>[],
	sources: ReadonlyMap<string, SourceMetadata>,
	dictionaryTextById: ReadonlyMap<string, string>,
): PlanEntry[] {
	return documents.map((doc) => {
		const identity = IndexedIdentity.parse(doc)
		const { id, type } = identity
		const source = sources.get(id)
		if (
			!type ||
			!isPublicPublished(identity) ||
			(source ? !isPublicPublished(source) : !isGeneratedDictionary(identity))
		) {
			return { action: 'delete', id }
		}

		if (!source || allowsDescription(identity, source)) {
			const parsed = TypesenseResourceSchema.safeParse(doc)
			if (!parsed.success) return { action: 'delete', id }
			return {
				action: 'public-description',
				document: {
					...parsed.data,
					id,
					search_body: source
						? (source.body ?? '')
						: (dictionaryTextById.get(id) ?? ''),
				},
			}
		}

		const parsed = PublicMetadataDocumentSchema.safeParse({
			...doc,
			title: source.title,
			slug: source.slug,
			summary: source.summary ?? '',
			// Video reconcile will restore verified free playback.
			mux_playback_id: null,
		})
		return parsed.success
			? {
					action: 'metadata',
					document: {
						...toPublicMetadataDocument(parsed.data),
						search_body: source.body ?? '',
					},
				}
			: { action: 'delete', id }
	})
}

// Report malformed provider responses without echoing document contents.
export function parseIndexExport(jsonl: string) {
	return jsonl
		.split('\n')
		.filter((line) => line.trim())
		.map((line) => {
			try {
				return z
					.object({ id: z.string().min(1) })
					.passthrough()
					.parse(JSON.parse(line))
			} catch {
				throw new Error('Typesense export returned an invalid document')
			}
		})
}
