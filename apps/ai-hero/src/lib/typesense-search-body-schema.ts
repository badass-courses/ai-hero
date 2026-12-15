import type { Client } from 'typesense'

export const SEARCH_BODY_FIELD = {
	name: 'search_body',
	type: 'string',
	index: true,
	optional: true,
	store: false,
} as const

export function hasSearchBodySchema(
	fields:
		| readonly {
				name: string
				type: string
				index?: boolean
				optional?: boolean
				store?: boolean
		  }[]
		| undefined,
) {
	const field = fields?.find(({ name }) => name === SEARCH_BODY_FIELD.name)
	return (
		field?.type === 'string' &&
		field.index !== false &&
		field.optional === true &&
		field.store === false
	)
}

/** Never let the collection wildcard implicitly create a stored body field. */
export async function requireSearchBodySchema(
	client: Client,
	collection: string,
) {
	const schema = await client.collections(collection).retrieve()
	if (!hasSearchBodySchema(schema.fields)) {
		throw new Error(
			'Typesense requires an indexed, optional, non-stored search_body field',
		)
	}
	return schema.name
}
