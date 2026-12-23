import type { Cohort, CohortPageProps } from '@/lib/cohort'
import type { Workshop } from '@/lib/workshops'

import type { Product } from '@coursebuilder/core/schemas'

/** Everything sent to a client component is public, including unused props. */
const CLIENT_COHORT_FIELDS = [
	'title',
	'description',
	'slug',
	'state',
	'visibility',
	'startsAt',
	'endsAt',
	'timezone',
	'image',
] as const

const CLIENT_PRODUCT_FIELDS = [
	'description',
	'slug',
	'image',
	'action',
	'state',
	'visibility',
	'openEnrollment',
	'closeEnrollment',
	'availableAfterDays',
	'accessDurationDays',
	'tier',
	'billingInterval',
	'defaultPriceId',
	'pricingSource',
	'stripeDefaultPriceIdentifier',
	'stripeLivemode',
] as const

export type ClientCohort = Cohort

/** Keeps display fields only, regardless of access or resource-tree depth. */
export function toClientCohort(cohort: Cohort): ClientCohort {
	const fields: Record<string, unknown> = {}
	for (const key of CLIENT_COHORT_FIELDS) {
		if (cohort.fields[key] !== undefined) fields[key] = cohort.fields[key]
	}
	return {
		id: cohort.id,
		type: cohort.type,
		fields,
		resources: [],
	} as unknown as ClientCohort
}

/** A pricing card cannot derive a destination from an erased resource graph. */
export type ClientProduct = Omit<Product, 'resources'> & { resources: [] }

/** Product display and commerce facts, never the attached content graph. */
export function toClientProduct(product: Product): ClientProduct {
	const fields = Object.fromEntries(
		CLIENT_PRODUCT_FIELDS.filter(
			(key) => product.fields[key] !== undefined,
		).map((key) => [key, product.fields[key]]),
	) as Pick<Product['fields'], (typeof CLIENT_PRODUCT_FIELDS)[number]>
	return withoutContent<ClientProduct>({
		id: product.id,
		organizationId: product.organizationId,
		name: product.name,
		key: product.key,
		type: product.type,
		fields,
		createdAt: product.createdAt,
		status: product.status,
		quantityAvailable: product.quantityAvailable,
		price: product.price,
		prices: product.prices,
		resources: [],
	})
}

/**
 * Defense for commerce envelopes too: upgrades and purchases can embed products,
 * and pricing arrives in a promise that React serializes after it resolves.
 * Preserve dates and promises rather than JSON-roundtripping commerce facts.
 */
export type WithoutPurchases<T> = T extends Date
	? T
	: T extends Promise<infer U>
		? Promise<WithoutPurchases<U>>
		: T extends readonly unknown[]
			? { [K in keyof T]: WithoutPurchases<T[K]> }
			: T extends object
				? { [K in keyof T as Exclude<K, 'purchases'>]: WithoutPurchases<T[K]> }
				: T

export function withoutContent<T>(value: T): WithoutPurchases<T>
export function withoutContent(value: unknown): unknown {
	if (value === null || typeof value !== 'object' || value instanceof Date) {
		return value
	}
	if (value instanceof Promise) {
		return value.then(withoutContent)
	}
	if (Array.isArray(value)) return value.map(withoutContent)
	return Object.fromEntries(
		Object.entries(value).flatMap(([key, item]) => {
			if (
				key === 'purchases' ||
				/body$/i.test(key) ||
				key === 'solution' ||
				key === 'attendeeInstructions' ||
				key === 'location' ||
				key === 'officeHoursSessions'
			) {
				return []
			}
			return [
				[
					key,
					key === 'resources' || key === 'resourceProducts'
						? []
						: withoutContent(item),
				],
			]
		}),
	)
}

/** Shared boundary for client pricing, including prop spreads. */
export function toClientPricingProps<
	T extends { product?: Product | null; products?: Product[] },
>(props: T): WithoutPurchases<T> {
	return withoutContent({
		...props,
		...(props.product ? { product: toClientProduct(props.product) } : {}),
		...(props.products
			? { products: props.products.map(toClientProduct) }
			: {}),
	})
}

/** Shape once, then use this envelope at every cohort client boundary. */
export function toClientCohortPageProps(
	props: CohortPageProps,
): WithoutPurchases<CohortPageProps> {
	return toClientPricingProps({
		...props,
		cohort: toClientCohort(props.cohort),
	})
}

/**
 * Listing fields only, so no workshop or lesson body, solution or video
 * reaches someone who hasn't bought the cohort.
 */
export function toPublicWorkshopListing(workshop: Workshop) {
	return {
		id: workshop.id,
		type: workshop.type,
		fields: {
			title: workshop.fields.title,
			slug: workshop.fields.slug,
			state: workshop.fields.state,
			visibility: workshop.fields.visibility,
			startsAt: workshop.fields.startsAt,
			timezone: workshop.fields.timezone,
		},
		resources: (workshop.resources ?? []).map((resourceItem) => ({
			...resourceItem,
			resource: {
				id: resourceItem.resource.id,
				type: resourceItem.resource.type,
				fields: {
					title: resourceItem.resource.fields?.title,
					slug: resourceItem.resource.fields?.slug,
					state: resourceItem.resource.fields?.state,
					visibility: resourceItem.resource.fields?.visibility,
				},
				resources: [],
			},
		})),
	}
}
