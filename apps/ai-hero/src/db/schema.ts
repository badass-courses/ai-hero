import { mysqlTable } from '@/db/mysql-table'
export { purchaseDecision } from './purchase-decision-schema'
export { giftCodeSlot, giftShareLink } from './gift-code-schema'
export { ccCreditReservation, ccCreditAllocation } from './cc-credit-schema'
import { relations, sql } from 'drizzle-orm'
import { CONTACT_EMAIL_STALE_SQL } from '@/lib/subscriber-marketing/contact-email-key-contract'
import {
	bigint,
	boolean,
	customType,
	decimal,
	double,
	index,
	int,
	json,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	varchar,
} from 'drizzle-orm/mysql-core'

import { getCourseBuilderSchema } from '@coursebuilder/adapter-drizzle/mysql'
import { guid } from '@coursebuilder/utils/guid'
import { contactEventId } from './contact-event-id'
import { longId } from './long-id'
import type { CourseSyncBinding, SyncPlan } from '@/course-sync/types'

const courseBuilderSchema = getCourseBuilderSchema(mysqlTable)

export const {
	accounts,
	accountsRelations,
	profiles,
	profilesRelations,
	permissions,
	permissionsRelations,
	rolePermissions,
	rolePermissionsRelations,
	roles,
	rolesRelations,
	sessions,
	sessionsRelations,
	userPermissions,
	userPermissionsRelations,
	userRoles,
	userRolesRelations,
	users,
	usersRelations,
	verificationTokens,
	couponRelations,
	merchantAccount,
	merchantCharge,
	merchantChargeRelations,
	merchantEvents,
	merchantEventsRelations,
	merchantCoupon,
	merchantCustomer,
	merchantPrice,
	merchantProduct,
	merchantSession,
	prices,
	products,
	productRelations,
	purchases,
	purchaseRelations,
	purchaseUserTransfer,
	purchaseUserTransferRelations,
	communicationChannel,
	communicationPreferenceTypes,
	communicationPreferences,
	communicationPreferencesRelations,
	contentContributions,
	contentContributionRelations,
	contentResource,
	contentResourceRelations,
	contentResourceTag,
	contentResourceTagRelations,
	tag,
	tagRelations,
	tagTag,
	tagTagRelations,
	contentResourceVersion,
	contentResourceVersionRelations,
	contentResourceResource,
	contentResourceResourceRelations,
	contributionTypes,
	contributionTypesRelations,
	resourceProgress,
	questionResponse,
	questionResponseRelations,
	contentResourceProduct,
	contentResourceProductRelations,
	upgradableProducts,
	upgradableProductsRelations,
	comments,
	commentsRelations,
	userPrefs,
	userPrefsRelations,
	organization,
	organizationRelations,
	organizationMemberships,
	organizationMembershipRelations,
	organizationMembershipRoles,
	organizationMembershipRolesRelations,
	merchantSubscription,
	merchantSubscriptionRelations,
	subscription,
	subscriptionRelations,
	deviceVerifications,
	deviceVerificationRelations,
	deviceAccessToken,
	deviceAccessTokenRelations,
	personalAccessToken,
	personalAccessTokenRelations,
	entitlements,
	entitlementsRelations,
	entitlementTypes,
} = courseBuilderSchema

/**
 * A coupon works only while `status` is 1, and the database fills in 0 when it
 * is left out. So every insert must say which it means; the types insist.
 */
type CouponTable = typeof courseBuilderSchema.coupon
export const coupon = courseBuilderSchema.coupon as CouponTable & {
	$inferInsert: { status: number }
}

export const checkoutLoginHandoff = mysqlTable(
	'CheckoutLoginHandoff',
	{
		nonceHash: varchar('nonceHash', { length: 64 }).notNull().primaryKey(),
		browserSessionHash: varchar('browserSessionHash', { length: 64 }).notNull(),
		country: varchar('country', { length: 2 }).notNull(),
		productId: varchar('productId', { length: 255 }).notNull(),
		quantity: int('quantity').notNull(),
		pppSelected: boolean('pppSelected').notNull(),
		state: varchar('state', { length: 32 }).notNull(),
		boundUserId: varchar('boundUserId', { length: 255 }),
		claimId: varchar('claimId', { length: 64 }),
		claimExpiresAt: timestamp('claimExpiresAt', { mode: 'date', fsp: 3 }),
		providerSessionId: varchar('providerSessionId', { length: 255 }),
		checkoutRedirect: text('checkoutRedirect'),
		failureCode: varchar('failureCode', { length: 255 }),
		issuedAt: timestamp('issuedAt', { mode: 'date', fsp: 3 }).notNull(),
		expiresAt: timestamp('expiresAt', { mode: 'date', fsp: 3 }).notNull(),
		completedAt: timestamp('completedAt', { mode: 'date', fsp: 3 }),
		updatedAt: timestamp('updatedAt', { mode: 'date', fsp: 3 })
			.defaultNow()
			.onUpdateNow()
			.notNull(),
	},
	(table) => ({
		expiresAtIdx: index('CheckoutLoginHandoff_expiresAt_idx').on(
			table.expiresAt,
		),
		stateIdx: index('CheckoutLoginHandoff_state_idx').on(table.state),
	}),
)

/**
 * Same-person evidence for a support-completed purchase transfer. Support
 * verified both accounts belong to one person, so the new account becomes the
 * invoice payer. Keyed by the upstream transfer id with no foreign key. A
 * transfer with no row here moves only the holder, as before. Only
 * support-complete writes it; self-service transfers never do.
 */
export const purchaseTransferSamePerson = mysqlTable(
	'PurchaseTransferSamePerson',
	{
		transferId: varchar('transferId', { length: 191 }).notNull().primaryKey(),
		verifiedBy: varchar('verifiedBy', { length: 64 }).notNull(),
		reason: text('reason').notNull(),
		proofRef: varchar('proofRef', { length: 255 }).notNull(),
		createdAt: timestamp('createdAt', { mode: 'date', fsp: 3 })
			.defaultNow()
			.notNull(),
	},
)

/**
 * Durable outbox for purchase-transfer lifecycle events (AIH-223).
 * A committed ownership change always writes a row here in the same
 * transaction; the Inngest publish happens after commit and records its
 * outcome, so a failed publish stays visible instead of vanishing.
 */
export const purchaseTransferOutbox = mysqlTable(
	'PurchaseTransferOutbox',
	{
		id: varchar('id', { length: 191 }).notNull().primaryKey(),
		purchaseUserTransferId: varchar('purchaseUserTransferId', {
			length: 191,
		}).notNull(),
		purchaseId: varchar('purchaseId', { length: 191 }).notNull(),
		sourceUserId: varchar('sourceUserId', { length: 191 }).notNull(),
		targetUserId: varchar('targetUserId', { length: 191 }).notNull(),
		eventName: varchar('eventName', { length: 255 }).notNull(),
		payload: json('payload').notNull(),
		status: varchar('status', { length: 32 }).notNull().default('PENDING'),
		attempts: int('attempts').notNull().default(0),
		lastError: text('lastError'),
		createdAt: timestamp('createdAt', { mode: 'date', fsp: 3 })
			.defaultNow()
			.notNull(),
		publishedAt: timestamp('publishedAt', { mode: 'date', fsp: 3 }),
		updatedAt: timestamp('updatedAt', { mode: 'date', fsp: 3 })
			.defaultNow()
			.onUpdateNow()
			.notNull(),
	},
	(table) => ({
		// One outbox row per transfer event: a resumed or replayed accept
		// upserts into this key instead of creating a duplicate row.
		transferEventUq: uniqueIndex('PurchaseTransferOutbox_transfer_event_uq').on(
			table.purchaseUserTransferId,
			table.eventName,
		),
		statusIdx: index('PurchaseTransferOutbox_status_idx').on(table.status),
	}),
)

/**
 * Draft-only Course Video Manager -> AI Hero control-plane records.
 * The binding is server-created and immutable; public callers never write target IDs.
 */
export const courseSyncBinding = mysqlTable(
	'CourseSyncBinding',
	{
		bindingId: varchar('bindingId', { length: 255 }).notNull().primaryKey(),
		sourceCourseId: varchar('sourceCourseId', { length: 255 }).notNull(),
		productId: varchar('productId', { length: 255 }).notNull(),
		// Legacy column name: cohort bindings store anchorCohortId here. No DB migration.
		anchorWorkshopId: varchar('anchorWorkshopId', { length: 255 }).notNull(),
		status: varchar('status', { length: 32 }).notNull(),
		binding: json('binding').$type<CourseSyncBinding>().notNull(),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
	},
	(table) => ({
		sourceCourseIdUq: uniqueIndex('CourseSyncBinding_sourceCourseId_uq').on(
			table.sourceCourseId,
		),
		targetUq: uniqueIndex('CourseSyncBinding_target_uq').on(
			table.productId,
			table.anchorWorkshopId,
		),
	}),
)

export const courseSyncSourceRevision = mysqlTable(
	'CourseSyncSourceRevision',
	{
		sourceRevisionId: varchar('sourceRevisionId', { length: 255 })
			.notNull()
			.primaryKey(),
		bindingId: varchar('bindingId', { length: 255 }).notNull(),
		courseVersionId: varchar('courseVersionId', { length: 255 }).notNull(),
		providerRevision: varchar('providerRevision', { length: 255 }).notNull(),
		manifestSha256: varchar('manifestSha256', { length: 64 }).notNull(),
		manifestSnapshotUri: varchar('manifestSnapshotUri', {
			length: 1000,
		}),
		manifest: json('manifest').$type<Record<string, unknown>>().notNull(),
		stagedAt: timestamp('stagedAt').notNull(),
	},
	(table) => ({
		bindingVersionUq: uniqueIndex(
			'CourseSyncSourceRevision_binding_version_uq',
		).on(table.bindingId, table.courseVersionId),
		bindingIdx: index('CourseSyncSourceRevision_binding_idx').on(
			table.bindingId,
		),
	}),
)

export const courseSyncSourceRevisionAsset = mysqlTable(
	'CourseSyncSourceRevisionAsset',
	{
		sourceRevisionId: varchar('sourceRevisionId', { length: 255 }).notNull(),
		sourceVideoId: varchar('sourceVideoId', { length: 255 }).notNull(),
		relativePath: varchar('relativePath', { length: 1000 }).notNull(),
		providerRevision: varchar('providerRevision', { length: 255 }).notNull(),
		producerSha256: varchar('producerSha256', { length: 64 }).notNull(),
		bytes: bigint('bytes', { mode: 'number' }).notNull(),
		snapshotUri: varchar('snapshotUri', { length: 1000 }),
		muxAssetId: varchar('muxAssetId', { length: 255 }),
		muxPlaybackId: varchar('muxPlaybackId', { length: 255 }),
		providerContentHash: varchar('providerContentHash', { length: 255 }),
		duration: double('duration'),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
	},
	(table) => ({
		revisionVideoUq: uniqueIndex(
			'CourseSyncSourceRevisionAsset_revision_video_uq',
		).on(table.sourceRevisionId, table.sourceVideoId),
		revisionIdx: index('CourseSyncSourceRevisionAsset_revision_idx').on(
			table.sourceRevisionId,
		),
	}),
)

export const courseSyncFrozenAssetReceipt = mysqlTable(
	'CourseSyncFrozenAssetReceipt',
	{
		receiptKey: varchar('receiptKey', { length: 64 }).notNull().primaryKey(),
		bindingId: varchar('bindingId', { length: 255 }).notNull(),
		courseVersionId: varchar('courseVersionId', { length: 255 }).notNull(),
		sourceVideoId: varchar('sourceVideoId', { length: 255 }).notNull(),
		relativePath: varchar('relativePath', { length: 1000 }).notNull(),
		providerRevision: varchar('providerRevision', { length: 255 }).notNull(),
		providerContentHash: varchar('providerContentHash', { length: 255 }),
		producerSha256: varchar('producerSha256', { length: 64 }).notNull(),
		bytes: bigint('bytes', { mode: 'number' }).notNull(),
		snapshotUri: varchar('snapshotUri', { length: 1000 }),
		muxAssetId: varchar('muxAssetId', { length: 255 }).notNull(),
		muxPlaybackId: varchar('muxPlaybackId', { length: 255 }),
		duration: double('duration'),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
		updatedAt: timestamp('updatedAt').defaultNow().onUpdateNow().notNull(),
	},
	(table) => ({
		bindingAssetIdx: index('CourseSyncFrozenAssetReceipt_binding_asset_idx').on(
			table.bindingId,
			table.producerSha256,
			table.bytes,
		),
	}),
)

export const courseSyncRun = mysqlTable(
	'CourseSyncRun',
	{
		runId: varchar('runId', { length: 255 }).notNull().primaryKey(),
		bindingId: varchar('bindingId', { length: 255 }).notNull(),
		sourceRevisionId: varchar('sourceRevisionId', { length: 255 }).notNull(),
		courseVersionId: varchar('courseVersionId', { length: 255 }).notNull(),
		state: varchar('state', { length: 32 }).notNull(),
		stageIdempotencyKey: varchar('stageIdempotencyKey', {
			length: 255,
		}).notNull(),
		stageFingerprint: varchar('stageFingerprint', { length: 64 }).notNull(),
		applyIdempotencyKey: varchar('applyIdempotencyKey', { length: 255 }),
		rollbackOfRunId: varchar('rollbackOfRunId', { length: 255 }),
		compensatingRunId: varchar('compensatingRunId', { length: 255 }),
		plan: json('plan').$type<SyncPlan>(),
		planSha256: varchar('planSha256', { length: 64 }),
		failureCode: varchar('failureCode', { length: 100 }),
		failureReason: text('failureReason'),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
		updatedAt: timestamp('updatedAt').defaultNow().onUpdateNow().notNull(),
	},
	(table) => ({
		stageKeyUq: uniqueIndex('CourseSyncRun_binding_stage_key_uq').on(
			table.bindingId,
			table.stageIdempotencyKey,
		),
		bindingStateIdx: index('CourseSyncRun_binding_state_idx').on(
			table.bindingId,
			table.state,
		),
		revisionIdx: index('CourseSyncRun_revision_idx').on(table.sourceRevisionId),
	}),
)

export const courseSyncRunResourceVersion = mysqlTable(
	'CourseSyncRunResourceVersion',
	{
		runId: varchar('runId', { length: 255 }).notNull(),
		resourceId: varchar('resourceId', { length: 255 }).notNull(),
		contentResourceVersionId: varchar('contentResourceVersionId', {
			length: 255,
		}).notNull(),
		parentVersionId: varchar('parentVersionId', { length: 255 }),
		previousParentResourceId: varchar('previousParentResourceId', {
			length: 255,
		}),
		previousPosition: int('previousPosition'),
		action: varchar('action', { length: 16 }).notNull(),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
	},
	(table) => ({
		runResourceUq: uniqueIndex(
			'CourseSyncRunResourceVersion_run_resource_uq',
		).on(table.runId, table.resourceId),
		runIdx: index('CourseSyncRunResourceVersion_run_idx').on(table.runId),
	}),
)

export const courseSyncPollState = mysqlTable('CourseSyncPollState', {
	bindingId: varchar('bindingId', { length: 255 }).notNull().primaryKey(),
	courseVersionId: varchar('courseVersionId', { length: 255 }).notNull(),
	providerRevision: varchar('providerRevision', { length: 255 }).notNull(),
	status: varchar('status', { length: 32 }).notNull(),
	consecutiveFailures: int('consecutiveFailures').notNull().default(0),
	controlPlaneRunId: varchar('controlPlaneRunId', { length: 255 }),
	failureClass: varchar('failureClass', { length: 100 }),
	applyPolicyOverride: varchar('applyPolicyOverride', { length: 32 }),
	updatedAt: timestamp('updatedAt').defaultNow().onUpdateNow().notNull(),
})

export const courseSyncPollLog = mysqlTable(
	'CourseSyncPollLog',
	{
		id: varchar('id', { length: 255 }).notNull().primaryKey(),
		bindingId: varchar('bindingId', { length: 255 }).notNull(),
		courseVersionId: varchar('courseVersionId', { length: 255 }).notNull(),
		providerRevision: varchar('providerRevision', { length: 255 }).notNull(),
		runId: varchar('runId', { length: 255 }).notNull(),
		controlPlaneRunId: varchar('controlPlaneRunId', { length: 255 }),
		stage: varchar('stage', { length: 32 }).notNull(),
		outcome: varchar('outcome', { length: 32 }).notNull(),
		failureClass: varchar('failureClass', { length: 100 }),
		metadata: json('metadata').$type<Record<string, unknown>>(),
		occurredAt: timestamp('occurredAt', { fsp: 3 }).notNull(),
	},
	(table) => ({
		versionTimeIdx: index('CourseSyncPollLog_version_time_idx').on(
			table.courseVersionId,
			table.occurredAt,
		),
		runTimeIdx: index('CourseSyncPollLog_run_time_idx').on(
			table.runId,
			table.occurredAt,
		),
	}),
)

/**
 * Shortlink table for URL shortening
 */
export const shortlink = mysqlTable('Shortlink', {
	id: varchar('id', { length: 255 })
		.notNull()
		.primaryKey()
		.$defaultFn(() => guid()),
	slug: varchar('slug', { length: 50 }).notNull().unique(),
	url: text('url').notNull(),
	description: varchar('description', { length: 255 }),
	metadata: json('metadata').$type<Record<string, unknown>>(),
	clicks: int('clicks').default(0).notNull(),
	createdById: varchar('createdById', { length: 255 }),
	createdAt: timestamp('createdAt').defaultNow().notNull(),
	updatedAt: timestamp('updatedAt').defaultNow().notNull(),
})

export const shortlinkRelations = relations(shortlink, ({ one, many }) => ({
	createdBy: one(users, {
		fields: [shortlink.createdById],
		references: [users.id],
	}),
	clicks: many(shortlinkClick),
	attributions: many(shortlinkAttribution),
}))

/**
 * Shortlink click events for analytics
 */
export const shortlinkClick = mysqlTable(
	'ShortlinkClick',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => guid()),
		shortlinkId: varchar('shortlinkId', { length: 255 }).notNull(),
		timestamp: timestamp('timestamp').defaultNow().notNull(),
		referrer: varchar('referrer', { length: 500 }),
		userAgent: varchar('userAgent', { length: 500 }),
		country: varchar('country', { length: 2 }),
		device: varchar('device', { length: 50 }),
		metadata: json('metadata').$type<Record<string, unknown>>(),
	},
	(table) => ({
		// Covers the ranged per-link aggregation used by analytics and shortlink
		// detail views.
		timestampShortlinkIdIdx: index(
			'ShortlinkClick_timestamp_shortlinkId_idx',
		).on(table.timestamp, table.shortlinkId),
	}),
)

export const shortlinkClickRelations = relations(shortlinkClick, ({ one }) => ({
	shortlink: one(shortlink, {
		fields: [shortlinkClick.shortlinkId],
		references: [shortlink.id],
	}),
}))

/**
 * Shortlink attribution tracking for signups/purchases
 */
export const shortlinkAttribution = mysqlTable(
	'ShortlinkAttribution',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => guid()),
		shortlinkId: varchar('shortlinkId', { length: 255 }).notNull(),
		userId: varchar('userId', { length: 255 }),
		email: varchar('email', { length: 255 }),
		type: varchar('type', { length: 50 }).notNull(),
		metadata: text('metadata'),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
	},
	(table) => ({
		// Serves the signup dedupe lookup in createShortlinkAttribution and, via
		// the shortlinkId prefix, the shortlink stats join and delete-by-shortlink.
		shortlinkEmailTypeIdx: index(
			'ShortlinkAttribution_shortlink_email_type_idx',
		).on(table.shortlinkId, table.email, table.type),
	}),
)

export const shortlinkAttributionRelations = relations(
	shortlinkAttribution,
	({ one }) => ({
		shortlink: one(shortlink, {
			fields: [shortlinkAttribution.shortlinkId],
			references: [shortlink.id],
		}),
		user: one(users, {
			fields: [shortlinkAttribution.userId],
			references: [users.id],
		}),
	}),
)

/**
 * Lean first-touch signup attribution for every newsletter form submit.
 * Separate from subscriber-marketing funnel tables on purpose.
 */
export const signupAttribution = mysqlTable(
	'SignupAttribution',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => guid()),
		email: varchar('email', { length: 255 }).notNull(),
		kitSubscriberId: varchar('kitSubscriberId', { length: 255 }),
		formId: varchar('formId', { length: 255 }).notNull().default('default'),
		landingPath: varchar('landingPath', { length: 500 }),
		referrer: varchar('referrer', { length: 500 }),
		utmSource: varchar('utmSource', { length: 255 }),
		utmMedium: varchar('utmMedium', { length: 255 }),
		utmCampaign: varchar('utmCampaign', { length: 255 }),
		utmContent: varchar('utmContent', { length: 255 }),
		utmTerm: varchar('utmTerm', { length: 255 }),
		clickIds: json('clickIds').$type<{
			gclid?: string
			gbraid?: string
			wbraid?: string
		}>(),
		capturedAt: timestamp('capturedAt'),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
	},
	(table) => ({
		emailFormIdUq: uniqueIndex('SignupAttribution_email_formId_uq').on(
			table.email,
			table.formId,
		),
		landingPathIdx: index('SignupAttribution_landingPath_idx').on(
			table.landingPath,
		),
		createdAtIdx: index('SignupAttribution_createdAt_idx').on(table.createdAt),
	}),
)

/**
 * Staged content read signals for gated subscriber marketing attribution.
 */
export const contentRead = mysqlTable(
	'ContentRead',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => guid()),
		sessionId: varchar('sessionId', { length: 255 }).notNull(),
		contactId: varchar('contactId', { length: 255 }),
		userId: varchar('userId', { length: 255 }),
		kitSubscriberId: varchar('kitSubscriberId', { length: 255 }),
		emailSha256: varchar('emailSha256', { length: 64 }),
		contentId: varchar('contentId', { length: 255 }).notNull(),
		contentSlug: varchar('contentSlug', { length: 255 }).notNull(),
		contentType: varchar('contentType', { length: 100 }).notNull(),
		parentSlug: varchar('parentSlug', { length: 255 }),
		readSignal: varchar('readSignal', { length: 50 }).notNull(),
		sourceShortlinkSlug: varchar('sourceShortlinkSlug', { length: 50 }),
		shortlinkMetadata:
			json('shortlinkMetadata').$type<Record<string, unknown>>(),
		firstTouch: json('firstTouch').$type<Record<string, unknown>>(),
		contentMetadata: json('contentMetadata')
			.$type<Record<string, unknown>>()
			.notNull(),
		pathname: varchar('pathname', { length: 500 }).notNull(),
		referrer: varchar('referrer', { length: 500 }),
		userAgent: varchar('userAgent', { length: 500 }),
		country: varchar('country', { length: 2 }),
		clientEventId: varchar('clientEventId', { length: 128 }).notNull(),
		semanticIdempotencyKey: varchar('semanticIdempotencyKey', {
			length: 500,
		}).notNull(),
		occurredAt: timestamp('occurredAt').notNull(),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
	},
	(table) => ({
		semanticIdempotencyKeyUq: uniqueIndex(
			'ContentRead_semanticIdempotencyKey_uq',
		).on(table.semanticIdempotencyKey),
		sessionIdIdx: index('ContentRead_sessionId_idx').on(table.sessionId),
		contactIdIdx: index('ContentRead_contactId_idx').on(table.contactId),
		kitSubscriberIdIdx: index('ContentRead_kitSubscriberId_idx').on(
			table.kitSubscriberId,
		),
		emailSha256Idx: index('ContentRead_emailSha256_idx').on(table.emailSha256),
		contentIdIdx: index('ContentRead_contentId_idx').on(table.contentId),
		occurredAtIdx: index('ContentRead_occurredAt_idx').on(table.occurredAt),
		sourceShortlinkSlugIdx: index('ContentRead_sourceShortlinkSlug_idx').on(
			table.sourceShortlinkSlug,
		),
	}),
)

/**
 * AI Hero Subscriber Marketing Automation Gate A durable shapes.
 * Logical names are intentionally unprefixed; mysqlTable adds AI_.
 */
// Migration-dependent: apply and verify the additive PLAN before deploying
// this table declaration. Existing unqualified Contact reads include these fields.
const emailKeyColumn = customType<{ data: string }>({
	dataType: () => 'varchar(67) CHARACTER SET ascii COLLATE ascii_bin',
})
const emailSourceColumn = customType<{ data: string }>({
	dataType: () => 'varchar(64) CHARACTER SET ascii COLLATE ascii_bin',
})
export const contact = mysqlTable(
	'Contact',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => guid()),
		userId: varchar('userId', { length: 255 }),
		email: varchar('email', { length: 255 }),
		name: varchar('name', { length: 255 }),
		lifecycle: varchar('lifecycle', { length: 50 }).notNull().default('new'),
		isProvisional: boolean('isProvisional').notNull().default(true),
		emailKey: emailKeyColumn('emailKey'),
		emailKeySource: emailSourceColumn('emailKeySource'),
		emailKeyStale: int('emailKeyStale').generatedAlwaysAs(
			sql.raw(CONTACT_EMAIL_STALE_SQL),
			{ mode: 'stored' },
		),
		optInAttribution: json('optInAttribution').$type<Record<string, unknown>>(),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
		updatedAt: timestamp('updatedAt').defaultNow().notNull(),
	},
	(table) => ({
		userIdIdx: index('Contact_userId_idx').on(table.userId),
		emailIdx: index('Contact_email_idx').on(table.email),
		emailKeyIdx: index('Contact_emailKey_idx').on(table.emailKey),
		emailKeyStaleIdx: index('Contact_emailKeyStale_idx').on(
			table.emailKeyStale,
		),
		lifecycleIdx: index('Contact_lifecycle_idx').on(table.lifecycle),
		createdAtIdx: index('Contact_createdAt_idx').on(table.createdAt),
	}),
)

export const providerIdentity = mysqlTable(
	'ProviderIdentity',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => longId()),
		contactId: varchar('contactId', { length: 255 }).notNull(),
		provider: varchar('provider', { length: 50 }).notNull(),
		externalId: varchar('externalId', { length: 255 }).notNull(),
		evidence: json('evidence').$type<Record<string, unknown>>().notNull(),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
		updatedAt: timestamp('updatedAt').defaultNow().notNull(),
	},
	(table) => ({
		providerExternalIdUq: uniqueIndex(
			'ProviderIdentity_provider_externalId_uq',
		).on(table.provider, table.externalId),
		contactIdIdx: index('ProviderIdentity_contactId_idx').on(table.contactId),
		providerIdx: index('ProviderIdentity_provider_idx').on(table.provider),
	}),
)

export const contactLink = mysqlTable(
	'ContactLink',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => guid()),
		contactId: varchar('contactId', { length: 255 }).notNull(),
		userId: varchar('userId', { length: 255 }).notNull(),
		reason: varchar('reason', { length: 255 }).notNull(),
		evidence: json('evidence').$type<Record<string, unknown>>().notNull(),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
	},
	(table) => ({
		contactIdIdx: index('ContactLink_contactId_idx').on(table.contactId),
		userIdIdx: index('ContactLink_userId_idx').on(table.userId),
		contactUserUq: uniqueIndex('ContactLink_contact_user_uq').on(
			table.contactId,
			table.userId,
		),
	}),
)

export const contactEvent = mysqlTable(
	'ContactEvent',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => contactEventId()),
		contactId: varchar('contactId', { length: 255 }).notNull(),
		providerIdentityId: varchar('providerIdentityId', {
			length: 255,
		}).notNull(),
		provider: varchar('provider', { length: 50 }).notNull(),
		providerEventId: varchar('providerEventId', { length: 255 }).notNull(),
		providerReference: varchar('providerReference', { length: 500 }).notNull(),
		eventType: varchar('eventType', { length: 100 }).notNull(),
		semanticIdempotencyKey: varchar('semanticIdempotencyKey', {
			length: 500,
		}).notNull(),
		privacyLevel: varchar('privacyLevel', { length: 50 }).notNull(),
		identityEvidence: json('identityEvidence')
			.$type<Record<string, unknown>>()
			.notNull(),
		payloadSummary: json('payloadSummary')
			.$type<Record<string, unknown>>()
			.notNull(),
		schemaVersion: int('schemaVersion').notNull(),
		occurredAt: timestamp('occurredAt').notNull(),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
	},
	(table) => ({
		semanticIdempotencyKeyUq: uniqueIndex(
			'ContactEvent_semanticIdempotencyKey_uq',
		).on(table.semanticIdempotencyKey),
		contactIdIdx: index('ContactEvent_contactId_idx').on(table.contactId),
		providerIdentityIdIdx: index('ContactEvent_providerIdentityId_idx').on(
			table.providerIdentityId,
		),
		providerReferenceIdx: index('ContactEvent_providerReference_idx').on(
			table.provider,
			table.providerEventId,
		),
		occurredAtIdx: index('ContactEvent_occurredAt_idx').on(table.occurredAt),
		eventTypeOccurredAtIdIdx: index(
			'ContactEvent_eventType_occurredAt_id_idx',
		).on(table.eventType, table.occurredAt, table.id),
		// Serves the value-path enrollment scan:
		// eventType = ? AND providerReference IN (...) — previously a full scan.
		eventTypeProviderReferenceIdx: index(
			'ContactEvent_eventType_providerReference_idx',
		).on(table.eventType, table.providerReference),
		// Serves the learner-flow keyset read: eventType equality, then contactId
		// in order for ORDER BY contactId / contactId > ? paging (DR 51).
		eventTypeContactIdIdx: index('ContactEvent_eventType_contactId_idx').on(
			table.eventType,
			table.contactId,
		),
		// Lookups by providerEventId alone cannot use the (provider, providerEventId) index.
		providerEventIdIdx: index('idx_ContactEvent_on_providerEventId').on(
			table.providerEventId,
		),
	}),
)

export const contactState = mysqlTable(
	'ContactState',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => longId()),
		contactId: varchar('contactId', { length: 255 }).notNull(),
		lifecycle: varchar('lifecycle', { length: 50 }).notNull(),
		primaryBucket: varchar('primaryBucket', { length: 150 }).notNull(),
		allBuckets: json('allBuckets').$type<string[]>().notNull(),
		whySignals: json('whySignals').$type<string[]>().notNull(),
		whoSignals: json('whoSignals').$type<string[]>().notNull(),
		confidence: decimal('confidence', { precision: 5, scale: 4 }).notNull(),
		rationale: json('rationale').$type<string[]>().notNull(),
		reviewSignals: json('reviewSignals').$type<string[]>().notNull(),
		humanReview: boolean('humanReview').notNull().default(false),
		optInAttribution: json('optInAttribution').$type<Record<string, unknown>>(),
		lastEventId: varchar('lastEventId', { length: 255 }).notNull(),
		schemaVersion: int('schemaVersion').notNull(),
		updatedAt: timestamp('updatedAt').defaultNow().notNull(),
	},
	(table) => ({
		contactIdUq: uniqueIndex('ContactState_contactId_uq').on(table.contactId),
		primaryBucketIdx: index('ContactState_primaryBucket_idx').on(
			table.primaryBucket,
		),
		lastEventIdIdx: index('ContactState_lastEventId_idx').on(table.lastEventId),
	}),
)

/**
 * A contact's recorded consent basis with its provenance, written in the
 * same transaction as the ContactState it justifies (stale-state ruling
 * 3n3ql6tzzof5s). Today only basis `purchase`: the verified Purchase (own
 * or seat claim) bound to the contact's user and address. Read only for
 * states whose lastEventId says purchase-init, so no other path touches it.
 */
export const contactConsent = mysqlTable(
	'ContactConsent',
	{
		id: varchar('id', { length: 255 }).notNull().primaryKey(),
		contactId: varchar('contactId', { length: 255 }).notNull(),
		basis: varchar('basis', { length: 32 }).notNull(),
		source: varchar('source', { length: 32 }).notNull(),
		productId: varchar('productId', { length: 191 }).notNull(),
		purchaseId: varchar('purchaseId', { length: 191 }).notNull(),
		bulkPurchaseId: varchar('bulkPurchaseId', { length: 191 }),
		purchasedAt: timestamp('purchasedAt', { mode: 'date', fsp: 3 }).notNull(),
		userId: varchar('userId', { length: 191 }).notNull(),
		email: varchar('email', { length: 255 }).notNull(),
		stateEventId: varchar('stateEventId', { length: 255 }).notNull(),
		recordedAt: timestamp('recordedAt', { mode: 'date', fsp: 3 }).notNull(),
	},
	(table) => ({
		contactIdUq: uniqueIndex('ContactConsent_contactId_uq').on(
			table.contactId,
		),
		stateEventIdIdx: index('ContactConsent_stateEventId_idx').on(
			table.stateEventId,
		),
		userIdIdx: index('ContactConsent_userId_idx').on(table.userId),
	}),
)

export const stateTransition = mysqlTable(
	'StateTransition',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => longId()),
		contactId: varchar('contactId', { length: 255 }).notNull(),
		fromStateId: varchar('fromStateId', { length: 255 }),
		toStateId: varchar('toStateId', { length: 255 }).notNull(),
		eventId: varchar('eventId', { length: 255 }).notNull(),
		signals: json('signals').$type<Record<string, unknown>>().notNull(),
		rationale: json('rationale').$type<string[]>().notNull(),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
	},
	(table) => ({
		contactIdIdx: index('StateTransition_contactId_idx').on(table.contactId),
		eventIdIdx: index('StateTransition_eventId_idx').on(table.eventId),
		toStateIdIdx: index('StateTransition_toStateId_idx').on(table.toStateId),
	}),
)

export const nextAction = mysqlTable(
	'NextAction',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => guid()),
		contactId: varchar('contactId', { length: 255 }).notNull(),
		contactStateId: varchar('contactStateId', { length: 255 }).notNull(),
		eventId: varchar('eventId', { length: 255 }).notNull(),
		type: varchar('type', { length: 100 }).notNull(),
		status: varchar('status', { length: 50 }).notNull(),
		gates: json('gates').$type<Record<string, unknown>[]>().notNull(),
		reviewReasons: json('reviewReasons').$type<string[]>().notNull(),
		rationale: json('rationale').$type<string[]>().notNull(),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
	},
	(table) => ({
		contactIdIdx: index('NextAction_contactId_idx').on(table.contactId),
		contactStateIdIdx: index('NextAction_contactStateId_idx').on(
			table.contactStateId,
		),
		eventIdIdx: index('NextAction_eventId_idx').on(table.eventId),
		statusIdx: index('NextAction_status_idx').on(table.status),
	}),
)

export const sideEffectIntent = mysqlTable(
	'SideEffectIntent',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => guid()),
		nextActionId: varchar('nextActionId', { length: 255 }).notNull(),
		contactId: varchar('contactId', { length: 255 }).notNull(),
		provider: varchar('provider', { length: 50 }).notNull(),
		type: varchar('type', { length: 100 }).notNull(),
		status: varchar('status', { length: 50 }).notNull(),
		completedAt: timestamp('completedAt', { fsp: 3 }),
		courseRunId: varchar('courseRunId', { length: 500 }),
		availableAt: timestamp('availableAt', { mode: 'date', fsp: 3 }),
		activeSlot: varchar('activeSlot', { length: 32 }),
		idempotencyKey: varchar('idempotencyKey', { length: 500 }).notNull(),
		gates: json('gates').$type<Record<string, unknown>[]>().notNull(),
		reviewReasons: json('reviewReasons').$type<string[]>().notNull(),
		metadata: json('metadata').$type<Record<string, unknown>>().notNull(),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
	},
	(table) => ({
		idempotencyKeyUq: uniqueIndex('SideEffectIntent_idempotencyKey_uq').on(
			table.idempotencyKey,
		),
		nextActionIdIdx: index('SideEffectIntent_nextActionId_idx').on(
			table.nextActionId,
		),
		contactIdIdx: index('SideEffectIntent_contactId_idx').on(table.contactId),
		statusIdx: index('SideEffectIntent_status_idx').on(table.status),
		// Serves the learner-flow keyset read: provider + type equality, then
		// contactId in order for DISTINCT / ORDER BY / contactId > ? paging (DR 51).
		providerTypeContactIdIdx: index(
			'SideEffectIntent_provider_type_contactId_idx',
		).on(table.provider, table.type, table.contactId),
		// Every value-path reader filters provider + type together; the executor
		// poll additionally filters status IN ('pending','failed') so the status
		// column rides the same index and completed rows are never examined.
		providerTypeStatusIdx: index(
			'SideEffectIntent_provider_type_status_idx',
		).on(table.provider, table.type, table.status),
		providerTypeStatusAvailableAtIdx: index(
			'SideEffectIntent_provider_type_status_availableAt_idx',
		).on(table.provider, table.type, table.status, table.availableAt),
		courseRunActiveSlotUq: uniqueIndex(
			'SideEffectIntent_courseRun_activeSlot_uq',
		).on(table.courseRunId, table.activeSlot),
	}),
)

export { automationControl, emailCourseCommit } from './email-course-schema'
export {
	contactProfileVersion,
	contactSyncCursor,
	valuePathLinkAnchor,
} from './contact-sync-schema'

export { drovrOutbox } from './drovr-outbox-schema'
export { integrationToken } from './integration-token-schema'
export {
	couponBatch, couponBatchAlert, couponBatchControl, couponBatchDay, couponBatchExportAudit,
	couponBatchGrant, couponBatchIntent, couponBatchItem,
} from './coupon-batch-schema'

export {
	evergreenOfferJourneyAttempt,
	evergreenOfferJourneyIntent,
	evergreenOfferJourneyCommit,
	evergreenOfferJourneyWake,
} from './evergreen-offer-journey-schema'

export const valuePathCertificateShare = mysqlTable(
	'ValuePathCertificateShare',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => guid()),
		slug: varchar('slug', { length: 64 }).notNull(),
		contactId: varchar('contactId', { length: 255 }).notNull(),
		resourceId: varchar('resourceId', { length: 255 }).notNull(),
		learnerName: varchar('learnerName', { length: 255 }).notNull(),
		courseName: varchar('courseName', { length: 255 }).notNull(),
		completedAt: timestamp('completedAt', { fsp: 3 }).notNull(),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
		updatedAt: timestamp('updatedAt').defaultNow().onUpdateNow().notNull(),
	},
	(table) => ({
		slugUq: uniqueIndex('ValuePathCertificateShare_slug_uq').on(table.slug),
		contactResourceUq: uniqueIndex(
			'ValuePathCertificateShare_contact_resource_uq',
		).on(table.contactId, table.resourceId),
		contactIdIdx: index('ValuePathCertificateShare_contactId_idx').on(
			table.contactId,
		),
	}),
)

export const googleAdsConversionUpload = mysqlTable(
	'GoogleAdsConversionUpload',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => guid()),
		purchaseId: varchar('purchaseId', { length: 255 }).notNull(),
		conversionActionResourceName: varchar('conversionActionResourceName', {
			length: 255,
		}).notNull(),
		clickIdType: varchar('clickIdType', { length: 20 }).notNull(),
		clickIdHash: varchar('clickIdHash', { length: 64 }).notNull(),
		attributionSource: varchar('attributionSource', { length: 40 })
			.notNull()
			.default('checkout'),
		conversionDateTime: varchar('conversionDateTime', { length: 40 }).notNull(),
		conversionValue: decimal('conversionValue', {
			precision: 12,
			scale: 2,
		}).notNull(),
		currencyCode: varchar('currencyCode', { length: 3 }).notNull(),
		orderId: varchar('orderId', { length: 255 }).notNull(),
		status: varchar('status', { length: 40 }).notNull(),
		attemptCount: int('attemptCount').notNull().default(0),
		idempotencyKey: varchar('idempotencyKey', { length: 500 }).notNull(),
		requestSummary: json('requestSummary')
			.$type<Record<string, unknown>>()
			.notNull(),
		responseSummary: json('responseSummary').$type<Record<string, unknown>>(),
		lastError: json('lastError').$type<Record<string, unknown>>(),
		lastAttemptAt: timestamp('lastAttemptAt'),
		uploadedAt: timestamp('uploadedAt'),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
		updatedAt: timestamp('updatedAt').defaultNow().onUpdateNow().notNull(),
	},
	(table) => ({
		idempotencyKeyUq: uniqueIndex(
			'GoogleAdsConversionUpload_idempotencyKey_uq',
		).on(table.idempotencyKey),
		purchaseIdIdx: index('GoogleAdsConversionUpload_purchaseId_idx').on(
			table.purchaseId,
		),
		statusIdx: index('GoogleAdsConversionUpload_status_idx').on(table.status),
		conversionActionIdx: index(
			'GoogleAdsConversionUpload_conversionAction_idx',
		).on(table.conversionActionResourceName),
	}),
)

export const googleAdsSignupConversionUpload = mysqlTable(
	'GoogleAdsSignupConversionUpload',
	{
		id: varchar('id', { length: 255 })
			.notNull()
			.primaryKey()
			.$defaultFn(() => guid()),
		contactId: varchar('contactId', { length: 255 }).notNull(),
		conversionActionResourceName: varchar('conversionActionResourceName', {
			length: 255,
		}).notNull(),
		clickIdType: varchar('clickIdType', { length: 20 }).notNull(),
		clickIdHash: varchar('clickIdHash', { length: 64 }).notNull(),
		conversionDateTime: varchar('conversionDateTime', { length: 40 }).notNull(),
		status: varchar('status', { length: 40 }).notNull(),
		attemptCount: int('attemptCount').notNull().default(0),
		idempotencyKey: varchar('idempotencyKey', { length: 500 }).notNull(),
		requestSummary: json('requestSummary')
			.$type<Record<string, unknown>>()
			.notNull(),
		responseSummary: json('responseSummary').$type<Record<string, unknown>>(),
		createdAt: timestamp('createdAt').defaultNow().notNull(),
		updatedAt: timestamp('updatedAt').defaultNow().onUpdateNow().notNull(),
	},
	(table) => ({
		idempotencyKeyUq: uniqueIndex(
			'GoogleAdsSignupConversionUpload_idempotencyKey_uq',
		).on(table.idempotencyKey),
		contactIdIdx: index('GoogleAdsSignupConversionUpload_contactId_idx').on(
			table.contactId,
		),
		statusIdx: index('GoogleAdsSignupConversionUpload_status_idx').on(
			table.status,
		),
	}),
)

export const contactRelations = relations(contact, ({ many, one }) => ({
	user: one(users, { fields: [contact.userId], references: [users.id] }),
	providerIdentities: many(providerIdentity),
	events: many(contactEvent),
	state: one(contactState),
	links: many(contactLink),
	nextActions: many(nextAction),
	sideEffectIntents: many(sideEffectIntent),
}))

export const providerIdentityRelations = relations(
	providerIdentity,
	({ one, many }) => ({
		contact: one(contact, {
			fields: [providerIdentity.contactId],
			references: [contact.id],
		}),
		events: many(contactEvent),
	}),
)

export const contactLinkRelations = relations(contactLink, ({ one }) => ({
	contact: one(contact, {
		fields: [contactLink.contactId],
		references: [contact.id],
	}),
	user: one(users, {
		fields: [contactLink.userId],
		references: [users.id],
	}),
}))

export const contactEventRelations = relations(
	contactEvent,
	({ one, many }) => ({
		contact: one(contact, {
			fields: [contactEvent.contactId],
			references: [contact.id],
		}),
		providerIdentity: one(providerIdentity, {
			fields: [contactEvent.providerIdentityId],
			references: [providerIdentity.id],
		}),
		transitions: many(stateTransition),
		nextActions: many(nextAction),
	}),
)

export const contactStateRelations = relations(
	contactState,
	({ one, many }) => ({
		contact: one(contact, {
			fields: [contactState.contactId],
			references: [contact.id],
		}),
		lastEvent: one(contactEvent, {
			fields: [contactState.lastEventId],
			references: [contactEvent.id],
		}),
		nextActions: many(nextAction),
	}),
)

export const stateTransitionRelations = relations(
	stateTransition,
	({ one }) => ({
		contact: one(contact, {
			fields: [stateTransition.contactId],
			references: [contact.id],
		}),
		event: one(contactEvent, {
			fields: [stateTransition.eventId],
			references: [contactEvent.id],
		}),
		toState: one(contactState, {
			fields: [stateTransition.toStateId],
			references: [contactState.id],
		}),
	}),
)

export const nextActionRelations = relations(nextAction, ({ one, many }) => ({
	contact: one(contact, {
		fields: [nextAction.contactId],
		references: [contact.id],
	}),
	contactState: one(contactState, {
		fields: [nextAction.contactStateId],
		references: [contactState.id],
	}),
	event: one(contactEvent, {
		fields: [nextAction.eventId],
		references: [contactEvent.id],
	}),
	sideEffectIntents: many(sideEffectIntent),
}))

export const sideEffectIntentRelations = relations(
	sideEffectIntent,
	({ one }) => ({
		contact: one(contact, {
			fields: [sideEffectIntent.contactId],
			references: [contact.id],
		}),
		nextAction: one(nextAction, {
			fields: [sideEffectIntent.nextActionId],
			references: [nextAction.id],
		}),
	}),
)

/**
 * Server-persisted invoice details (AIH-259). One row per purchase and
 * merchant charge, edited by the purchase owner or a team manager on the
 * invoice page, or prefilled through the guarded support seam. Values are
 * billing details: they must never appear in URLs, logs, or analytics events.
 *
 * `updatedByUserId` is only ever an app user (owner/manager saves).
 * Support writes leave it null and set `supportOperatorId` instead, since
 * support operators are not app users.
 */
export const invoiceSettings = mysqlTable(
	'InvoiceSettings',
	{
		// Revocation counter. Details saves must never overwrite this field.
		linkVersion: int('linkVersion', { unsigned: true }).notNull().default(1),
		purchaseId: varchar('purchaseId', { length: 255 }).notNull(),
		merchantChargeId: varchar('merchantChargeId', { length: 255 }).notNull(),
		recipientName: varchar('recipientName', { length: 255 }),
		companyName: varchar('companyName', { length: 255 }),
		address: text('address'),
		taxId: varchar('taxId', { length: 100 }),
		notes: text('notes'),
		source: varchar('source', { length: 20 }).notNull().default('owner'),
		updatedByUserId: varchar('updatedByUserId', { length: 255 }),
		supportOperatorId: varchar('supportOperatorId', { length: 255 }),
		createdAt: timestamp('createdAt', { fsp: 3 }).defaultNow().notNull(),
		updatedAt: timestamp('updatedAt', { fsp: 3 })
			.defaultNow()
			.onUpdateNow()
			.notNull(),
	},
	(table) => ({
		pk: primaryKey({ columns: [table.purchaseId, table.merchantChargeId] }),
	}),
)

/**
 * Redacted audit receipt for every support-driven invoice prefill attempt
 * that reached a resolved purchase (AIH-259). Carries identifiers, audit
 * metadata, the caller-supplied input hash, and the outcome. Never billing
 * values.
 *
 * `requestKey` is set only on `prefilled` receipts and is unique, which makes
 * it the atomic replay guard for an exact signed request (MySQL unique
 * indexes ignore NULLs, so every other outcome stays retryable).
 */
export const supportInvoicePrefillReceipts = mysqlTable(
	'SupportInvoicePrefillReceipt',
	{
		id: varchar('id', { length: 191 }).notNull().primaryKey(),
		purchaseId: varchar('purchaseId', { length: 255 }).notNull(),
		merchantChargeId: varchar('merchantChargeId', { length: 255 }).notNull(),
		runId: varchar('runId', { length: 255 }).notNull(),
		conversationId: varchar('conversationId', { length: 255 }).notNull(),
		operatorId: varchar('operatorId', { length: 255 }).notNull(),
		approvalReference: varchar('approvalReference', { length: 255 }).notNull(),
		expectedInboundId: varchar('expectedInboundId', { length: 255 }).notNull(),
		inputHash: varchar('inputHash', { length: 64 }).notNull(),
		requestKey: varchar('requestKey', { length: 64 }),
		outcome: varchar('outcome', { length: 40 }).notNull(),
		readbackMatched: boolean('readbackMatched'),
		createdAt: timestamp('createdAt', { fsp: 3 }).defaultNow().notNull(),
	},
	(table) => ({
		purchaseIdx: index('sipr_purchase_idx').on(table.purchaseId),
		requestKeyIdx: uniqueIndex('sipr_request_key_uidx').on(table.requestKey),
	}),
)
