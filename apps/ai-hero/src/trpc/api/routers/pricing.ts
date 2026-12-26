import { headers } from 'next/headers'
import { courseBuilderAdapter, db } from '@/db'
import { entitlementTypes } from '@/db/schema'
import { AUTHORITATIVE_PRODUCT_IDS } from '@/lib/c5-pricing/decision'
import { couponTryRefused } from '@/lib/coupon-tries'
import { authorizeExclusiveCouponSelection } from '@/lib/exclusive-coupon-authorization'
import { paidCouponPricingView } from '@/lib/paid-coupon-pricing-view'
import { getServerAuthSession } from '@/server/auth'
import { createTRPCRouter, publicProcedure } from '@/trpc/api/trpc'
import { isAfter } from 'date-fns'
import { eq } from 'drizzle-orm'
import { z } from 'zod'

import { formatPricesForProduct } from '@coursebuilder/commerce'
import { TRPCError } from '@trpc/server'
import { isProductForSale } from '@/lib/product-availability'
import { getSaleProduct } from '@/lib/product-sale'
import { toClientPricingProps, withoutContent } from '@/lib/cohort-client-shape'
import { propsForCommerce } from '@/lib/coupon-display'
import { ownsProductForBuyBox } from '@/lib/owns-product-for-buy-box'
import {
	Coupon,
	Product,
	productSchema,
	Purchase,
} from '@coursebuilder/core/schemas'
import { find } from '@coursebuilder/nodash'

const merchantCouponSchema = z.object({
	id: z.string(),
	type: z.string().nullable().optional(),
})

const PricingFormattedInputSchema = z.object({
	productId: z.string().optional(),
	quantity: z.number(),
	couponId: z.string().optional(),
	merchantCoupon: merchantCouponSchema.optional().nullable(),
	upgradeFromPurchaseId: z.string().optional(),
	autoApplyPPP: z.boolean().default(true),
	code: z.string().optional(),
})

export const getValidPurchases = (purchases: any[]): Purchase[] => {
	return purchases.filter((purchase: Purchase) =>
		['Valid', 'Restricted'].includes(purchase.status),
	)
}

const checkForAnyAvailableUpgrades = async ({
	upgradeFromPurchaseId,
	productId,
	purchases,
}: {
	upgradeFromPurchaseId: string | undefined
	productId: string
	purchases: Array<{ id: string; productId: string; status: string }>
	country: string
}) => {
	if (upgradeFromPurchaseId) return upgradeFromPurchaseId

	const validPurchases = getValidPurchases(purchases)
	const productIdsAlreadyPurchased = validPurchases.map(
		(purchase) => purchase.productId,
	)

	const potentialUpgrades =
		await courseBuilderAdapter.availableUpgradesForProduct(
			validPurchases,
			productId,
		)

	type AvailableUpgrade = Awaited<
		ReturnType<typeof courseBuilderAdapter.availableUpgradesForProduct>
	>[0]
	const typedPotentialUpgrades = potentialUpgrades as AvailableUpgrade[]
	// filter out potential upgrades that have already been purchased
	const availableUpgrades = typedPotentialUpgrades.filter(
		(availableUpgrade): availableUpgrade is AvailableUpgrade => {
			return !productIdsAlreadyPurchased.includes(
				availableUpgrade.upgradableTo.id,
			)
		},
	)

	return find(validPurchases, (purchase) => {
		const upgradeProductIds = availableUpgrades.map(
			(upgrade) => upgrade.upgradableFrom.id,
		)
		return upgradeProductIds.includes(purchase.productId)
	})?.id
}

const CheckForAvailableCouponsSchema = PricingFormattedInputSchema.pick({
	merchantCoupon: true,
	couponId: true,
	code: true,
	productId: true,
	quantity: true,
}).extend({
	unitPrice: z.number(),
})
type CheckForAvailableCoupons = z.infer<typeof CheckForAvailableCouponsSchema>

/**
 * @deprecated prefer `validateCoupon`
 * @param coupon
 */
export function couponIsValid(coupon?: Coupon | null) {
	if (coupon) {
		const unlimitedUse = coupon.maxUses === -1
		const now = new Date()
		if (!unlimitedUse && coupon.usedCount >= coupon.maxUses) return false
		if (coupon.expires && isAfter(now, coupon.expires)) return false
	} else {
		return false
	}
	return true
}

async function getActiveMerchantCoupon({
	productId,
	siteCouponId,
	code,
	unitPrice,
	quantity,
}: {
	productId: string | undefined
	siteCouponId: string | undefined
	code: string | undefined
	unitPrice: number
	quantity: number
}) {
	let activeMerchantCoupon = null
	let usedCouponId

	const defaultCoupons = productId
		? await courseBuilderAdapter.getDefaultCoupon([productId])
		: undefined

	const defaultMerchantCoupon = defaultCoupons
		? defaultCoupons.defaultMerchantCoupon
		: null

	const incomingCoupon = await courseBuilderAdapter.couponForIdOrCode({
		couponId: siteCouponId,
		code,
	})

	if (
		// compare the discounts if there is a coupon and site/sale running
		incomingCoupon?.merchantCoupon &&
		couponIsValid(incomingCoupon) &&
		defaultMerchantCoupon
	) {
		// use whichever coupon provides the bigger discount
		// by calculating actual discount amounts in dollars
		const { merchantCoupon: incomingMerchantCoupon } = incomingCoupon
		const subtotal = unitPrice * quantity

		// Calculate incoming coupon discount amount
		const incomingDiscountAmount =
			incomingMerchantCoupon.amountDiscount !== null &&
			incomingMerchantCoupon.amountDiscount !== undefined &&
			incomingMerchantCoupon.amountDiscount > 0
				? (incomingMerchantCoupon.amountDiscount / 100) * quantity // Convert cents to dollars and apply per seat
				: (incomingMerchantCoupon.percentageDiscount || 0) * subtotal

		// Calculate default coupon discount amount
		const defaultDiscountAmount =
			defaultMerchantCoupon.amountDiscount !== null &&
			defaultMerchantCoupon.amountDiscount !== undefined &&
			defaultMerchantCoupon.amountDiscount > 0
				? (defaultMerchantCoupon.amountDiscount / 100) * quantity // Convert cents to dollars and apply per seat
				: (defaultMerchantCoupon.percentageDiscount || 0) * subtotal

		// Choose the coupon with the higher discount amount
		if (incomingDiscountAmount >= defaultDiscountAmount) {
			activeMerchantCoupon = incomingMerchantCoupon
			usedCouponId = incomingCoupon.id
		} else {
			activeMerchantCoupon = defaultMerchantCoupon
			usedCouponId = defaultCoupons?.defaultCoupon?.id
		}
	} else if (
		// if it's a coupon, use it
		incomingCoupon?.merchantCoupon &&
		couponIsValid(incomingCoupon)
	) {
		activeMerchantCoupon = incomingCoupon.merchantCoupon
		usedCouponId = incomingCoupon.id
	} else if (
		// if a sale is running, use that
		defaultMerchantCoupon
	) {
		activeMerchantCoupon = defaultMerchantCoupon
		usedCouponId = defaultCoupons?.defaultCoupon?.id
	}

	const defaultCoupon = defaultCoupons?.defaultCoupon

	return {
		usedCouponId,
		activeMerchantCoupon,
		...(defaultCoupon &&
			defaultCoupon.merchantCouponId === activeMerchantCoupon?.id && {
				defaultCoupon,
			}),
	}
}

const checkForAvailableCoupons = async ({
	merchantCoupon,
	couponId,
	productId,
	unitPrice,
	quantity,
}: CheckForAvailableCoupons) => {
	// explicit incoming merchant coupons are honored
	// without checking for other potential coupons
	// if there is no explicit incoming merchant coupon
	// we check for default/global coupon or an incoming code
	if (merchantCoupon?.id) {
		return {
			activeMerchantCoupon: merchantCoupon,
			defaultCoupon: undefined,
		}
	} else {
		const { activeMerchantCoupon, defaultCoupon, usedCouponId } =
			await getActiveMerchantCoupon({
				siteCouponId: couponId,
				productId,
				code: undefined,
				unitPrice,
				quantity,
			})

		// Always prefer the default coupon as the base coupon when one exists
		// (stacking logic in formatPricesForProduct will add entitlement-based discounts on top)
		if (defaultCoupon && defaultCoupon.merchantCouponId) {
			const defaultMerchantCoupon =
				await courseBuilderAdapter.getMerchantCoupon(
					defaultCoupon.merchantCouponId,
				)

			if (defaultMerchantCoupon) {
				return {
					activeMerchantCoupon: defaultMerchantCoupon,
					defaultCoupon,
					usedCouponId: defaultCoupon.id,
				}
			}
		}

		return {
			activeMerchantCoupon,
			defaultCoupon,
			usedCouponId,
		}
	}
}

export const pricingRouter = createTRPCRouter({
	propsForCommerce: publicProcedure
		.input(
			z.object({
				code: z.string().optional(),
				coupon: z.string().optional(),
				allowPurchase: z.string().optional(),
				productId: z.string().optional(),
			}),
		)
		.query(async ({ ctx, input }) => {
			const token = await getServerAuthSession()

			const productId = input.productId
			const [product] = productId
				? await db.query.products.findMany({
						where: (products, { eq }) => eq(products.id, productId),
					})
				: []
			if (productId && (!product || !isProductForSale(product))) {
				throw new TRPCError({ code: 'NOT_FOUND' })
			}
			const products = product ? [product] : []

			const countryCode =
				(await headers()).get('x-vercel-ip-country') ||
				process.env.DEFAULT_COUNTRY ||
				'US'
			const props = await propsForCommerce(
				{
					query: input,
					userId: token?.session?.user?.id,
					products: z.array(productSchema).parse(products),
					countryCode,
				},
				courseBuilderAdapter,
			)
			const { purchases, ...display } = props
			return toClientPricingProps({
				...display,
				hasPurchasedCurrentProduct: ownsProductForBuyBox(purchases, productId),
				// The index heading historically hides for any purchase of this product.
				hasPurchaseRecord: Boolean(
					productId && purchases?.some((p) => p.productId === productId),
				),
			})
		}),
	formatted: publicProcedure
		.input(PricingFormattedInputSchema)
		.query(async ({ ctx, input }) => {
			const {
				productId,
				quantity,
				merchantCoupon,
				upgradeFromPurchaseId: _upgradeFromPurchaseId,
				autoApplyPPP,
			} = input

			const token = await getServerAuthSession()

			const verifiedUserId = token?.session?.user?.id

			if (!productId || !(await getSaleProduct(productId))) {
				throw new TRPCError({ code: 'NOT_FOUND' })
			}

			const couponId = (await couponTryRefused(input.couponId))
				? undefined
				: input.couponId
			const couponAuthorization = await authorizeExclusiveCouponSelection({
				adapter: courseBuilderAdapter,
				verifiedUserId,
				productId,
				quantity,
				requestedMerchantCouponId: merchantCoupon?.id,
				requestedSiteCouponId: couponId,
			})
			const paidCouponUsedUp =
				couponAuthorization.paidCouponUsedUp &&
				!AUTHORITATIVE_PRODUCT_IDS.has(productId)
			const authorizedMerchantCoupon =
				couponAuthorization.entitlementMerchantCouponId
					? await courseBuilderAdapter.getMerchantCoupon(
							couponAuthorization.entitlementMerchantCouponId,
						)
					: couponAuthorization.authorized
						? merchantCoupon
						: undefined
			const authorizedCouponId = couponAuthorization.authorized
				? couponAuthorization.entitlementCouponId || couponId
				: undefined

			// Seats they bought for a team aren't theirs, so they aren't a place
			// they have, or one to upgrade.
			const purchases = getValidPurchases(
				await courseBuilderAdapter.getPurchasesForUser(verifiedUserId),
			).filter(({ bulkCouponId }) => !bulkCouponId)

			const country =
				(await headers()).get('x-vercel-ip-country') ||
				process.env.DEFAULT_COUNTRY ||
				'US'

			// An authoritative product has no upgrade path: its credit replaces
			// the upgrade discount, and Course Builder refuses the upgrade.
			const upgradable = !AUTHORITATIVE_PRODUCT_IDS.has(productId)
			let upgradeFromPurchaseId = upgradable
				? await checkForAnyAvailableUpgrades({
						upgradeFromPurchaseId: _upgradeFromPurchaseId,
						productId,
						purchases,
						country,
					})
				: undefined

			const restrictedPurchase = purchases.find((purchase) => {
				return (
					purchase.productId === productId && purchase.status === 'Restricted'
				)
			})

			if (restrictedPurchase && upgradable) {
				const validPurchase = purchases.find((purchase) => {
					return purchase.productId === productId && purchase.status === 'Valid'
				})

				if (!validPurchase) {
					upgradeFromPurchaseId = restrictedPurchase.id
				}
			}

			// Get product price for coupon comparison
			const price = await courseBuilderAdapter.getPriceForProduct(productId)
			const unitPrice = price?.unitAmount || 0

			const {
				activeMerchantCoupon,
				defaultCoupon,
				usedCouponId: selectedCouponId,
			} = await checkForAvailableCoupons({
				merchantCoupon: authorizedMerchantCoupon,
				couponId: authorizedCouponId,
				productId,
				unitPrice,
				quantity,
			})
			const usedCouponId =
				couponAuthorization.entitlementCouponId || selectedCouponId

			// Only enable stacking if the user has an entitlement-based coupon
			// Stacking should ONLY happen when there's an entitlement (special credit)
			// NOT for regular users with PPP or site-wide coupons
			let hasEntitlementCoupon = false
			if (verifiedUserId) {
				// Look up entitlement type by canonical name to avoid hard-coding IDs
				const couponCreditEntitlementType =
					await db.query.entitlementTypes.findFirst({
						where: eq(entitlementTypes.name, 'apply_special_credit'),
					})

				if (couponCreditEntitlementType) {
					const entitlements =
						await courseBuilderAdapter.getEntitlementsForUser({
							userId: verifiedUserId,
							sourceType: 'COUPON',
							entitlementType: couponCreditEntitlementType.id,
						})

					hasEntitlementCoupon = entitlements.length > 0
				}
			}

			const productPrices = await formatPricesForProduct({
				productId,
				country,
				quantity,
				merchantCouponId: activeMerchantCoupon?.id,
				...(upgradeFromPurchaseId && { upgradeFromPurchaseId }),
				userId: verifiedUserId,
				// A stripped PPP selection means the client disabled autoApplyPPP
				// while asking for PPP; re-enable it so server pricing re-derives
				// PPP from the trusted country instead of silently dropping it.
				autoApplyPPP:
					autoApplyPPP ||
					Boolean(
						!couponAuthorization.authorized && couponAuthorization.requestedPPP,
					),
				preferStacking: hasEntitlementCoupon,
				usedCouponId,
				ctx: paidCouponPricingView(courseBuilderAdapter),
			})

			return withoutContent({
				...productPrices,
				...(paidCouponUsedUp && { paidCouponUsedUp }),
				...(defaultCoupon && { defaultCoupon }),
			})
		}),
	defaultCoupon: publicProcedure.query(async ({ ctx }) => {
		const token = await getServerAuthSession()
		const verifiedUserId = token?.session?.user?.id

		let purchases: Purchase[] = []

		if (verifiedUserId) {
			purchases = getValidPurchases(
				await courseBuilderAdapter.getPurchasesForUser(verifiedUserId),
			)
		}
		const products = await db.query.products.findMany({
			columns: { id: true, name: true },
		})

		if (!products) return null

		const productIds = products.map((product) => product.id)

		const defaultCoupons =
			productIds.length > 0 &&
			(await courseBuilderAdapter.getDefaultCoupon(productIds))

		const defaultCoupon = defaultCoupons && defaultCoupons?.defaultCoupon

		const hasPurchasedProductFromDefaultCoupon =
			defaultCoupon &&
			purchases.some((purchase) => {
				return purchase.productId === defaultCoupon.restrictedToProductId
			})

		if (!hasPurchasedProductFromDefaultCoupon && defaultCoupon) {
			const product = products.find((product) => {
				return product.id === defaultCoupon.restrictedToProductId
			})
			return {
				...defaultCoupon,
				product: product && { id: product.id, name: product.name },
			}
		}

		return null
	}),
})
