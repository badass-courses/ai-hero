import { hasRole } from '@/ability/has-role'
import { skipPreviewEffect } from '@/lib/preview-effects'
import { unstable_cache } from 'next/cache'
import { cookies, headers } from 'next/headers'
import { courseBuilderAdapter, db } from '@/db'
import {
	accounts as accountsTable,
	contentResource,
	contentResourceResource,
	entitlements as entitlementsTable,
	entitlementTypes,
	organizationMemberships,
	products,
} from '@/db/schema'
import { env } from '@/env.mjs'
import { ownsProductForBuyBox } from '@/lib/owns-product-for-buy-box'
import { getServerAuthSession } from '@/server/auth'
import { log } from '@/server/logger'
import { getCachedDefaultCoupon } from '@/lib/default-coupon'
import { withAnonymousPricingContext } from '@/lib/c5-pricing/anonymous-pricing-context'
import { COMP_COOKIE, parseCompCookie } from '@/lib/coupon-batches/browser-claim'
import { PRODUCT as COMP_PRODUCT } from '@/lib/coupon-batches/namespace'
import { isPubliclyViewable } from '@/lib/public-content-visibility'
import { couponTryRefused } from '@/lib/coupon-tries'
import { getPurchaseCount } from '@/lib/purchase-count'
import { visibleToViewer } from '@/lib/viewer-visibility'
import { and, asc, eq, gt, isNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'

import { propsForCommerce } from '@/lib/coupon-display'
import type { User } from '@coursebuilder/core/schemas'
import {
	Product,
	productSchema,
	Purchase as PurchaseSchema,
} from '@coursebuilder/core/schemas'
import type { PricingData } from '@coursebuilder/commerce/types'
import { first } from '@coursebuilder/nodash'

import { checkCohortCertificateEligibilityFromWorkshops } from './certificates'
import { CohortAccess, CohortSchema } from './cohort'
import type { Cohort } from './cohort'
import { getAllUserEntitlements } from './entitlements-query'
import {
	resolvePricingLoaderCoupon,
	type ResolvedPricingLoaderCoupon,
} from './pricing-decisions'
import { getPricingData } from './pricing-query'
import { getModuleProgressForUser } from './progress'
import { getSaleBannerData } from './sale-banner'
import { WorkshopSchema } from './workshops'
import type { Workshop } from './workshops'

export async function getCohort(cohortIdOrSlug: string) {
	const cohortData = await db.query.contentResource.findFirst({
		where: and(
			eq(contentResource.type, 'cohort'),
			or(
				eq(contentResource.id, cohortIdOrSlug),
				eq(
					sql`JSON_EXTRACT (${contentResource.fields}, "$.slug")`,
					cohortIdOrSlug,
				),
			),
		),
		with: {
			resources: {
				where: isNull(contentResourceResource.deletedAt),
				with: {
					resource: {
						with: {
							resources: {
								where: isNull(contentResourceResource.deletedAt),
								with: {
									resource: true,
								},
								orderBy: [asc(contentResourceResource.position)],
							},
						},
					},
				},
				orderBy: [asc(contentResourceResource.position)],
			},
			resourceProducts: {
				with: {
					product: {
						with: {
							price: true,
						},
					},
				},
			},
		},
	})

	if (!cohortData) {
		void log.debug('cohort.not_found', { slugOrId: cohortIdOrSlug })
		return null
	}

	const parsedCohort = CohortSchema.safeParse(cohortData)
	if (!parsedCohort.success) {
		void log.error('cohort.parse.error', {
			cohortIdOrSlug,
			cohortId: cohortData?.id,
			error: parsedCohort.error.message,
		})
		return null
	}

	return parsedCohort.data
}

/**
 * The cached cohort in any state, drafts and deleted ones included. Check the
 * viewer (`visibleToViewer`) before rendering it.
 */
export const getCachedCohortAnyState = unstable_cache(
	async (cohortIdOrSlug: string) => getCohort(cohortIdOrSlug),
	['cohort'],
	{ revalidate: 3600, tags: ['cohort'] },
)

/** The cached cohort, or null when the public may not see it. */
export async function getCachedCohort(cohortIdOrSlug: string) {
	const cohort = await getCachedCohortAnyState(cohortIdOrSlug)
	return isPubliclyViewable(cohort) ? cohort : null
}

export async function getOpenCohort() {
	const now = new Date()

	const cohortsData = await db.query.contentResource.findMany({
		where: eq(contentResource.type, 'cohort'),
		with: {
			resourceProducts: {
				with: {
					product: {
						with: {
							price: true,
						},
					},
				},
			},
		},
	})

	const cohorts = z.array(CohortSchema).safeParse(cohortsData)
	if (!cohorts.success) return null

	const { session } = await getServerAuthSession()
	const userId = session?.user?.id

	const userPurchases = userId
		? await courseBuilderAdapter.getPurchasesForUser(userId)
		: []

	for (const cohort of cohorts.data) {
		if (cohort.fields.visibility !== 'public') continue

		const product = cohort.resourceProducts?.[0]?.product
		if (!product) continue

		const { openEnrollment, closeEnrollment } = product.fields ?? {}
		if (!openEnrollment) continue

		const isOpen =
			new Date(openEnrollment) < now &&
			(!closeEnrollment || new Date(closeEnrollment) > now)

		if (!isOpen) continue

		const hasPurchased = userPurchases?.some(
			(p: PurchaseSchema) =>
				p.productId === product.id &&
				(p.status === 'Valid' || p.status === 'Restricted'),
		)

		if (hasPurchased) continue

		return cohort
	}

	return null
}

export type CohortPageData = {
	cohort: Cohort
	session: Awaited<ReturnType<typeof getServerAuthSession>>['session']
	ability: Awaited<ReturnType<typeof getServerAuthSession>>['ability']
	user:
		| NonNullable<
				Awaited<ReturnType<typeof getServerAuthSession>>['session']
		  >['user']
		| null
	currentOrganization: string | null
	hasCompletedCohort: boolean
	product: Product | null
	pricingDataLoader: ReturnType<typeof getPricingData>
	commerceProps: Awaited<ReturnType<typeof propsForCommerce>>
	privateCompAvailable: boolean
	purchaseCount: number
	quantityAvailable: number
	totalQuantity: number
	hasPurchasedCurrentProduct: boolean
	hasAccessToCohort: boolean
	/** Access comes from the reviewer role alone: they can read it, not own it. */
	isReviewOnlyAccess: boolean
	readableWorkshopIds: ReadonlySet<string>
	existingPurchase:
		| Awaited<
				ReturnType<typeof courseBuilderAdapter.getPurchaseDetails>
		  >['existingPurchase']
		| null
	defaultCoupon:
		| Extract<
				Awaited<ReturnType<typeof courseBuilderAdapter.getDefaultCoupon>>,
				{ defaultCoupon: unknown }
		  >['defaultCoupon']
		| null
	resolvedLoaderCoupon: ResolvedPricingLoaderCoupon
	saleData: Awaited<ReturnType<typeof getSaleBannerData>> | null
	workshops: Workshop[]
	workshopProgressMap: Map<string, Promise<any>>
}

function getWorkshopResourcesFromCohort(cohort: Cohort): Workshop[] {
	return (cohort.resources ?? [])
		.map((resourceItem) => resourceItem.resource)
		.filter((resource): resource is Workshop => resource?.type === 'workshop')
}

export function parseCohortProduct(cohort: Cohort): Product | null {
	const rawProduct = first(cohort.resourceProducts)?.product
	const productToValidate =
		rawProduct && rawProduct.price
			? {
					...rawProduct,
					price: {
						...rawProduct.price,
						createdAt:
							typeof rawProduct.price.createdAt === 'string'
								? new Date(rawProduct.price.createdAt)
								: rawProduct.price.createdAt,
						updatedAt:
							typeof rawProduct.price.updatedAt === 'string'
								? new Date(rawProduct.price.updatedAt)
								: rawProduct.price.updatedAt,
					},
				}
			: rawProduct

	const productParsed = productSchema.safeParse(productToValidate)
	return productParsed.success ? productParsed.data : null
}

export type PublicCohortPageData = {
	cohort: Cohort
	product: Product | null
	pricingDataLoader: ReturnType<typeof getPricingData>
	commerceProps: Awaited<ReturnType<typeof propsForCommerce>>
	purchaseCount: number
	quantityAvailable: number
	totalQuantity: number
	defaultCoupon: CohortPageData['defaultCoupon']
	saleData: CohortPageData['saleData']
	workshops: Workshop[]
}

export const PUBLIC_COHORT_PRICING_REVALIDATE_SECONDS = 30

const getCachedPublicCohortPricing = unstable_cache(
	async (productId: string) => {
		const countryCode = process.env.DEFAULT_COUNTRY || 'US'
		return withAnonymousPricingContext(countryCode, async () => {
			const product = await courseBuilderAdapter.getProduct(productId)
			if (!product) return null

			const couponResult = await courseBuilderAdapter.getDefaultCoupon([
				product.id,
			])
			const defaultCoupon = couponResult?.defaultCoupon ?? null
			const merchantCouponId = defaultCoupon?.merchantCouponId ?? undefined
			const usedCouponId = merchantCouponId ? defaultCoupon?.id : undefined

			const [pricingData, commerceProps, saleData] = await Promise.all([
				getPricingData({
					productId: product.id,
					merchantCouponId,
					usedCouponId,
				}),
				propsForCommerce(
					{
						query: {},
						userId: undefined,
						products: [product],
						countryCode,
					},
					courseBuilderAdapter,
				),
				defaultCoupon ? getSaleBannerData(defaultCoupon) : Promise.resolve(null),
			])

			return {
				pricingData,
				commerceProps,
				defaultCoupon,
				saleData,
				productQuantityAvailable: product.quantityAvailable ?? -1,
			}
		})
	},
	['public-cohort-pricing-v1'],
	{
		revalidate: PUBLIC_COHORT_PRICING_REVALIDATE_SECONDS,
		tags: ['products', 'pricing', 'default-coupon'],
	},
)

/**
 * Anonymous, request-free data loader for the static ISR `/cohorts/[slug]` shell.
 * Reads no cookies, headers, session, or searchParams so Vercel can serve signed-out
 * visitors directly from the CDN/ISR cache.
 */
export async function loadPublicCohortPageData(
	cohortSlug: string,
): Promise<PublicCohortPageData | null> {
	const cohort = await getCachedCohort(cohortSlug)
	if (!cohort) return null

	const workshops = getWorkshopResourcesFromCohort(cohort)
	const product = parseCohortProduct(cohort)
	const countryCode = process.env.DEFAULT_COUNTRY || 'US'

	if (!product) {
		const commerceProps = await withAnonymousPricingContext(countryCode, () =>
			propsForCommerce(
				{
					query: {},
					userId: undefined,
					products: [],
					countryCode,
				},
				courseBuilderAdapter,
			),
		)
		commerceProps.products = []

		return {
			cohort,
			product: null,
			pricingDataLoader: Promise.resolve<PricingData>({
				formattedPrice: null,
				purchaseToUpgrade: null,
				quantityAvailable: -1,
			}),
			commerceProps,
			purchaseCount: 0,
			quantityAvailable: -1,
			totalQuantity: 0,
			defaultCoupon: null,
			saleData: null,
			workshops,
		}
	}

	const cachedPricing = await getCachedPublicCohortPricing(product.id)

	let defaultCoupon: CohortPageData['defaultCoupon'] =
		cachedPricing?.defaultCoupon
			? {
					...cachedPricing.defaultCoupon,
					createdAt: cachedPricing.defaultCoupon.createdAt
						? new Date(cachedPricing.defaultCoupon.createdAt)
						: null,
					expires: cachedPricing.defaultCoupon.expires
						? new Date(cachedPricing.defaultCoupon.expires)
						: null,
				}
			: null
	let saleData: CohortPageData['saleData'] = cachedPricing?.saleData ?? null
	let pricingData: PricingData = cachedPricing?.pricingData ?? {
		formattedPrice: null,
		purchaseToUpgrade: null,
		quantityAvailable: -1,
	}
	let baseCommerceProps = cachedPricing?.commerceProps

	// Never serve an expired default coupon from a cached ISR/data entry, and
	// recompute + strip coupon fields from commerceProps so an expired coupon
	// can never reach checkout.
	const couponExpired = Boolean(
		defaultCoupon?.expires && defaultCoupon.expires <= new Date(),
	)
	if (couponExpired) {
		defaultCoupon = null
		saleData = null
		const [freshPricingData, freshCommerceProps] =
			await withAnonymousPricingContext(countryCode, () =>
				Promise.all([
					getPricingData({ productId: product.id }),
					propsForCommerce(
						{
							query: {},
							userId: undefined,
							products: [product],
							countryCode,
						},
						courseBuilderAdapter,
					),
				]),
			)
		pricingData = freshPricingData
		baseCommerceProps = {
			...freshCommerceProps,
			couponFromCode: undefined,
			couponIdFromCoupon: undefined,
		}
	} else if (!baseCommerceProps) {
		baseCommerceProps = await withAnonymousPricingContext(countryCode, () =>
			propsForCommerce(
				{
					query: {},
					userId: undefined,
					products: [product],
					countryCode,
				},
				courseBuilderAdapter,
			),
		)
	}

	const commerceProps: Awaited<ReturnType<typeof propsForCommerce>> = {
		...baseCommerceProps,
		products: [product],
	}

	const productQuantity =
		cachedPricing?.productQuantityAvailable ?? product.quantityAvailable ?? -1
	const totalQuantity = productQuantity >= 0 ? productQuantity : 0
	const quantityAvailable = pricingData.quantityAvailable
	const purchaseCount =
		productQuantity >= 0 && quantityAvailable >= 0
			? Math.max(0, productQuantity - quantityAvailable)
			: 0

	return {
		cohort,
		product,
		pricingDataLoader: Promise.resolve(pricingData),
		commerceProps,
		purchaseCount,
		quantityAvailable,
		totalQuantity,
		defaultCoupon,
		saleData,
		workshops,
	}
}

export async function loadCohortPageData(
	cohortSlug: string,
	searchParams: Record<string, string | string[] | undefined>,
): Promise<CohortPageData> {
	const [cohort, authResult] = await Promise.all([
		getCachedCohortAnyState(cohortSlug).then(visibleToViewer),
		getServerAuthSession(),
	])

	if (!cohort) {
		throw new Error(`Cohort not found: ${cohortSlug}`)
	}

	const session = authResult?.session ?? null
	const ability = authResult?.ability ?? null
	const user = session?.user ?? null
	const headerList = await headers()
	const currentOrganization = headerList.get('x-organization-id')

	const workshops = getWorkshopResourcesFromCohort(cohort)
	const readableWorkshopIds = new Set<string>()
	const isEditor = ability?.can('update', 'Content') ?? false
	// Not `ability.can('read', 'Content')`: any conditional read rule passes that.
	const isReviewer = !isEditor && hasRole({ user, role: 'reviewer' })
	if (!isEditor && !isReviewer && user?.id && workshops.length > 0) {
		const cohortEntitlementType = await db.query.entitlementTypes.findFirst({
			where: eq(entitlementTypes.name, 'cohort_content_access'),
		})

		if (cohortEntitlementType) {
			const activeEntitlements = await getAllUserEntitlements(user.id)
			for (const entitlement of activeEntitlements) {
				if (entitlement.entitlementType !== cohortEntitlementType.id) continue
				const ids = entitlement.metadata?.contentIds
				if (!Array.isArray(ids)) continue
				for (const id of ids) {
					if (typeof id === 'string') readableWorkshopIds.add(id)
				}
			}
		}
	}

	// A shared workshop is not a ticket to the rest of its cohort.
	const hasAccessToCohort =
		isEditor ||
		isReviewer ||
		(workshops.length > 0 &&
			workshops.every(({ id }) => readableWorkshopIds.has(id)))

	const certificatePromise = checkCohortCertificateEligibilityFromWorkshops(
		workshops,
		user?.id,
	)

	const parsedProduct = parseCohortProduct(cohort)

	let product: Product | null = null
	let pricingDataLoader: ReturnType<typeof getPricingData> =
		Promise.resolve<PricingData>({
			formattedPrice: null,
			purchaseToUpgrade: null,
			quantityAvailable: -1,
		})
	let commerceProps: Awaited<ReturnType<typeof propsForCommerce>>
	let privateCompAvailable = false
	let purchaseCount = 0
	let quantityAvailable = -1
	let totalQuantity = 0
	let hasPurchasedCurrentProduct = false
	let existingPurchase: CohortPageData['existingPurchase'] = null
	let defaultCoupon: CohortPageData['defaultCoupon'] = null
	let resolvedLoaderCoupon: ResolvedPricingLoaderCoupon = {
		merchantCouponId: undefined,
		usedCouponId: undefined,
		source: 'none',
	}
	let saleData: CohortPageData['saleData'] = null

	if (parsedProduct) {
		product = parsedProduct

		const countryCode =
			headerList.get('x-vercel-ip-country') ||
			process.env.DEFAULT_COUNTRY ||
			'US'

		if (product.id === COMP_PRODUCT && process.env.AIH_COUPON_BATCH_ENABLED === 'true') {
			const entry = parseCompCookie((await cookies()).get(COMP_COOKIE)?.value)
			if (entry?.path.toLowerCase() === `/cohorts/${cohortSlug.toLowerCase()}`) {
				const { c5CompAvailable } = await import('@/lib/coupon-batches/free-selector')
				privateCompAvailable = await c5CompAvailable(db, entry.code)
			}
		}
		const [commercePropsResult, purchaseCountResult, productQuantityResult] =
			await Promise.all([
				propsForCommerce(
					{
						query: searchParams,
						userId: user?.id,
						products: [product],
						countryCode,
					},
					courseBuilderAdapter,
				),
				getPurchaseCount(product.id),
				db
					.select({ quantityAvailable: products.quantityAvailable })
					.from(products)
					.where(eq(products.id, product.id))
					.then((res) => res[0]),
			])

		const couponResult = await getCachedDefaultCoupon([product.id])
		const defaultCouponFromAdapter = couponResult?.defaultCoupon ?? null

		commerceProps = {
			...commercePropsResult,
			products: [product],
		}

		// Determine the active merchant coupon for pricing data (explicit comp/code before default)
		resolvedLoaderCoupon = await resolvePricingLoaderCoupon({
			couponIdFromCoupon: commerceProps.couponIdFromCoupon,
			couponFromCode: commerceProps.couponFromCode,
			defaultCoupon: defaultCouponFromAdapter,
			lookupCouponById: async (couponId) =>
				(await couponTryRefused(couponId))
					? null
					: courseBuilderAdapter.couponForIdOrCode({ couponId }),
		})
		const { merchantCouponId, usedCouponId } = resolvedLoaderCoupon

		// Create pricing data loader with coupon information
		pricingDataLoader = getPricingData({
			productId: product.id,
			merchantCouponId,
			usedCouponId,
		})

		purchaseCount = purchaseCountResult
		const productQuantity = productQuantityResult?.quantityAvailable ?? -1
		totalQuantity = productQuantity >= 0 ? productQuantity : 0

		quantityAvailable =
			productQuantity >= 0 ? Math.max(0, productQuantity - purchaseCount) : -1

		const currentProductId = product?.id

		if (user && currentProductId) {
			const purchaseForProduct = commerceProps.purchases?.find(
				(purchase: PurchaseSchema) => purchase.productId === currentProductId,
			)

			if (purchaseForProduct) {
				const purchaseDetails = await courseBuilderAdapter.getPurchaseDetails(
					purchaseForProduct.id,
					user.id,
				)

				hasPurchasedCurrentProduct = ownsProductForBuyBox(
					commerceProps.purchases,
					currentProductId,
				)
				existingPurchase = purchaseDetails.existingPurchase
			}
		}

		if (defaultCouponFromAdapter) {
			defaultCoupon = defaultCouponFromAdapter
			saleData = await getSaleBannerData(defaultCouponFromAdapter)
		}
	} else {
		commerceProps = await propsForCommerce(
			{
				query: searchParams,
				userId: user?.id,
				products: [],
				countryCode:
					headerList.get('x-vercel-ip-country') ||
					process.env.DEFAULT_COUNTRY ||
					'US',
			},
			courseBuilderAdapter,
		)

		commerceProps.products = []
	}

	const workshopProgressMap = new Map<string, Promise<any>>()
	if (user) {
		for (const workshop of workshops) {
			workshopProgressMap.set(
				workshop.fields.slug,
				getModuleProgressForUser(workshop.fields.slug),
			)
		}
	}

	const { hasCompletedCohort } = await certificatePromise

	return {
		cohort,
		session,
		ability,
		user,
		currentOrganization,
		hasCompletedCohort,
		product,
		pricingDataLoader,
		commerceProps,
		privateCompAvailable,
		purchaseCount,
		quantityAvailable,
		totalQuantity,
		hasPurchasedCurrentProduct,
		hasAccessToCohort,
		isReviewOnlyAccess: isReviewer && !hasPurchasedCurrentProduct,
		readableWorkshopIds,
		existingPurchase,
		defaultCoupon,
		resolvedLoaderCoupon,
		saleData,
		workshops,
		workshopProgressMap,
	}
}

/**
 * Get all modules in a cohort
 * @param cohortId - The ID of the cohort to get modules for
 * @returns An array of modules
 */
export async function getAllWorkshopsInCohort(cohortId: string) {
	try {
		const results = await db
			.select()
			.from(contentResourceResource)
			.innerJoin(
				contentResource,
				eq(contentResource.id, contentResourceResource.resourceId),
			)
			.where(
				and(
					eq(contentResource.type, 'workshop'),
					eq(contentResourceResource.resourceOfId, cohortId),
					isNull(contentResourceResource.deletedAt),
				),
			)
			.orderBy(asc(contentResourceResource.position))

		return results.map((r) => {
			const parsed = WorkshopSchema.safeParse(r.ContentResource)
			if (!parsed.success) {
				void log.error('cohort.workshop.parse.error', {
					cohortId,
					workshopId: r.ContentResource?.id,
					error: parsed.error.message,
				})
				throw new Error(`Invalid workshop data for cohort ${cohortId}`)
			}
			return parsed.data
		})
	} catch (error) {
		void log.error('cohort.workshop.query.error', {
			cohortId,
			error: error instanceof Error ? error.message : String(error),
		})
		throw error
	}
}
/**
 * Check if a user has access to a cohort
 * @param organizationId - The ID of the organization to check cohort access for
 * @param userId - The ID of the user to check cohort access for
 * @param cohortSlug - The slug of the cohort to check access for
 * @returns The cohort access information if the user has access, null otherwise
 */
export async function checkCohortAccess(
	organizationId: string,
	userId: string,
	cohortSlug: string,
): Promise<CohortAccess | null> {
	// First, get the user's membership in the organization
	const membership = await db.query.organizationMemberships.findFirst({
		where: and(
			eq(organizationMemberships.organizationId, organizationId),
			eq(organizationMemberships.userId, userId),
		),
	})

	if (!membership) {
		return null // User is not a member of the organization
	}

	const cohortEntitlementType = await db.query.entitlementTypes.findFirst({
		where: eq(entitlementTypes.name, 'cohort_content_access'),
	})

	if (!cohortEntitlementType) {
		return null // Cohort entitlement type not found
	}

	const validEntitlements = await db.query.entitlements.findMany({
		where: and(
			eq(entitlementsTable.organizationMembershipId, membership.id), // Use membershipId
			eq(entitlementsTable.entitlementType, cohortEntitlementType.id),
			or(
				isNull(entitlementsTable.expiresAt),
				gt(entitlementsTable.expiresAt, sql`CURRENT_TIMESTAMP`),
			),
			isNull(entitlementsTable.deletedAt),
		),
	})

	const cohortEntitlement = validEntitlements.find(
		(e) => e.sourceType === 'cohort',
	)

	if (!cohortEntitlement || !cohortEntitlement.metadata) return null

	return {
		tier: cohortEntitlement.metadata.tier,
		contentIds: cohortEntitlement.metadata.contentIds,
		expiresAt: cohortEntitlement.expiresAt,
		discordRoleId: cohortEntitlement.metadata.discordRoleId,
	}
}

/**
 * Sync the Discord roles for a user
 * @param organizationId - The ID of the organization to sync the Discord roles for
 * @param user - The user to sync the Discord roles for
 */
export async function syncDiscordRoles(organizationId: string, user: User) {
	const accounts = await db.query.accounts.findMany({
		where: and(
			eq(accountsTable.userId, user.id),
			eq(accountsTable.provider, 'discord'),
		),
	})

	const discordAccount = accounts[0]
	if (!discordAccount?.access_token) return

	// Get the user's membership in the specified organization
	const membership = await db.query.organizationMemberships.findFirst({
		where: and(
			eq(organizationMemberships.organizationId, organizationId),
			eq(organizationMemberships.userId, user.id),
		),
	})

	if (!membership) {
		return // User is not a member of this organization
	}

	const entitlements = await db.query.entitlements.findMany({
		where: and(
			eq(entitlementsTable.organizationMembershipId, membership.id),
			eq(entitlementsTable.entitlementType, 'cohort_discord_role'),
			or(
				isNull(entitlementsTable.expiresAt),
				gt(entitlementsTable.expiresAt, sql`CURRENT_TIMESTAMP`),
			),
			isNull(entitlementsTable.deletedAt),
		),
	})

	try {
		const currentRoles = await fetchDiscordRoles(discordAccount.access_token)
		const requiredRoles = entitlements.flatMap((e) => e.metadata?.roleIds || [])

		for (const roleId of requiredRoles) {
			if (!currentRoles.includes(roleId)) {
				await addDiscordRole(discordAccount.access_token, roleId)
			}
		}
	} catch (error) {
		void log.error('cohort.discord.sync.error', {
			organizationId,
			userId: user.id,
			error: error instanceof Error ? error.message : String(error),
		})
		throw new Error('Discord role sync failed')
	}
}

async function fetchDiscordRoles(accessToken: string): Promise<string[]> {
	const response = await fetch('https://discord.com/api/users/@me/guilds', {
		headers: { Authorization: `Bearer ${accessToken}` },
	})

	if (!response.ok) return []
	const guilds = await response.json()
	return guilds.flatMap((g: any) => g.roles || [])
}

/**
 * Add a Discord role to a user
 * @param accessToken - The access token for the user
 * @param roleId - The ID of the role to add
 */
async function addDiscordRole(accessToken: string, roleId: string) {
	if (skipPreviewEffect('Discord writes')) return
	await fetch(
		`https://discord.com/api/guilds/${env.DISCORD_GUILD_ID}/members/@me/roles/${roleId}`,
		{
			method: 'PUT',
			headers: {
				Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
				'Content-Type': 'application/json',
			},
		},
	)
}
