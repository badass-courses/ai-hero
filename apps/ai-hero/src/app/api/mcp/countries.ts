import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db'
import { rowsOf } from '@/lib/analytics/learning-progress'
import { promoWindow } from '@/lib/analytics/promos'
import type { productWindow } from './inputs'

// Same paid statuses as the database provider, with regional evidence from
// promos-query. Group in MySQL so no purchase or buyer rows reach the tool.
export async function countries(input: z.output<typeof productWindow>) {
	const from = input.range === 'all' ? null : promoWindow(input).from
	const regional = sql`(p.status = 'Restricted' OR m.type = 'ppp' OR bm.type = 'ppp'
		OR d.restriction = 'region' OR JSON_UNQUOTE(JSON_EXTRACT(p.fields, '$.restrictionAtPurchase')) = 'region')`
	const result =
		await db.execute(sql`SELECT p.country, COUNT(*) AS count, SUM(p.totalAmount) AS revenue,
		SUM(CASE WHEN ${regional} THEN 1 ELSE 0 END) AS pppCount,
		SUM(CASE WHEN ${regional} THEN p.totalAmount ELSE 0 END) AS pppRevenue
		FROM AI_Purchase p
		LEFT JOIN AI_Coupon c ON c.id = p.couponId
		LEFT JOIN AI_MerchantCoupon m ON m.id = COALESCE(c.merchantCouponId, p.couponId)
		LEFT JOIN AI_Coupon bc ON bc.id = p.bulkCouponId
		LEFT JOIN AI_MerchantCoupon bm ON bm.id = bc.merchantCouponId
		LEFT JOIN AI_PurchaseDecision d ON d.purchaseId = p.id
		WHERE p.status IN ('Valid','Restricted') AND p.totalAmount > 0
		${from ? sql`AND p.createdAt >= FROM_UNIXTIME(${Date.parse(from)}/1000)` : sql``}
		${input.productId ? sql`AND p.productId = ${input.productId}` : sql``}
		GROUP BY p.country ORDER BY revenue DESC`)
	const value = z
		.union([z.number(), z.bigint(), z.string().min(1)])
		.pipe(z.coerce.number())
	return z
		.array(
			z.object({
				country: z
					.string()
					.regex(/^[a-z]{2,3}$/i)
					.catch('(unknown)'),
				count: value,
				revenue: value,
				pppCount: value,
				pppRevenue: value,
			}),
		)
		.parse(rowsOf(result, 'Country revenue'))
}
