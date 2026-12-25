import 'server-only'

import { courseBuilderAdapter } from '@/db'

/** The whole stored product with what is attached to it, so for the server only. */
export async function getProduct(productSlugOrId?: string) {
	return courseBuilderAdapter.getProduct(productSlugOrId)
}
