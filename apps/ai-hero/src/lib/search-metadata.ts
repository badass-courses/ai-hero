import { metaDescription } from './meta-description'

type SearchFields = {
	title: string
	description?: string | null
	seoTitle?: string | null
	seoDescription?: string | null
}

/**
 * Title and description for the page `<head>` and search results.
 * An editor can set `seoTitle` / `seoDescription` to change the search snippet
 * without touching the on-page title or description. Blank values fall back.
 */
export function searchMetadata(fields: SearchFields) {
	const seoTitle = fields.seoTitle?.trim()
	const seoDescription = fields.seoDescription?.trim()
	return {
		title: seoTitle || fields.title,
		description: metaDescription(seoDescription || fields.description),
	}
}
