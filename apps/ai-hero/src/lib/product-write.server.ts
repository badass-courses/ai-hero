import 'server-only'

import { courseBuilderAdapter, db } from '@/db'
import { contentResourceProduct } from '@/db/schema'
import { assertCanManageAll } from '@/server/admin-access'
import { eq } from 'drizzle-orm'

import type { ContentResource } from '@coursebuilder/core/schemas'

/**
 * Attach a resource to a product as an authenticated site admin.
 *
 * @param input - The resource and destination product ID.
 * @returns The saved relation with its joined resource and product.
 * @throws When the viewer is unauthorized or the product does not exist.
 * @example await addResourceToProduct({ resource, productId: product.id })
 */
export async function addResourceToProduct({
	resource,
	productId,
}: {
	resource: ContentResource
	productId: string
}) {
	const user = await assertCanManageAll()

	const product = await courseBuilderAdapter.getProduct(productId)

	if (!product) {
		throw new Error(`Product not found for id (${productId})`)
	}

	await db.insert(contentResourceProduct).values({
		resourceId: resource.id,
		productId,
		position: product.resources?.length || 0,
		metadata: {
			addedBy: user.id,
		},
	})

	return db.query.contentResourceProduct.findFirst({
		where: eq(contentResourceProduct.resourceId, resource.id),
		with: {
			resource: true,
			product: true,
		},
	})
}
