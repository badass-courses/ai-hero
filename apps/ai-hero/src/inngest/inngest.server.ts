import {
	emailProvider,
	magicLinkIdentity as provisionedIdentity,
} from '@/coursebuilder/email-provider'
import { partyProvider } from '@/coursebuilder/party-provider'
import { slackProvider } from '@/coursebuilder/slack-provider'
import { stripeProvider } from '@/coursebuilder/stripe-provider'
import type { rawCourseBuilderAdapter } from '@/db'
import { env } from '@/env.mjs'
import {
	AI_CODING_DICTIONARY_SOURCE_CHANGED_EVENT,
	AiCodingDictionarySourceChanged,
} from '@/inngest/events/ai-coding-dictionary'
import {
	CONTENT_RESOURCE_INDEX_REQUESTED_EVENT,
	ContentResourceIndexRequested,
} from '@/inngest/events/content-resource-index'
import {
	GITHUB_SOURCE_SYNC_REQUESTED_EVENT,
	GithubSourceSyncRequested,
} from '@/inngest/events/github-source'
import {
	EMAIL_SEND_BROADCAST,
	EmailSendBroadcast,
} from '@/inngest/events/email-send-broadcast'
import {
	ENSURE_PERSONAL_ORGANIZATION_EVENT,
	EnsurePersonalOrganization,
} from '@/inngest/events/ensure-personal-organization'
import {
	GRANT_COUPON_ENTITLEMENTS_FOR_PURCHASE_EVENT,
	GrantCouponEntitlementsForPurchase,
} from '@/inngest/events/grant-coupon-entitlements-for-purchase'
import {
	GRANT_LEGEND_DISCORD_ROLE_EVENT,
	GrantLegendDiscordRole,
} from '@/inngest/events/grant-legend-discord-role'
import {
	POST_PURCHASE_DISCORD_ROLE_REQUESTED_EVENT,
	POST_PURCHASE_WELCOME_EMAIL_REQUESTED_EVENT,
	PostPurchaseDiscordRoleRequested,
	PostPurchaseWelcomeEmailRequested,
} from '@/inngest/events/post-purchase-async'
import {
	IMAGE_RESOURCE_CREATED_EVENT,
	ImageResourceCreated,
} from '@/inngest/events/image-resource-created'
import {
	CHECKOUT_RECONCILE_FULFILL_EVENT,
	CheckoutReconcileFulfillRequested,
} from '@/inngest/events/checkout-reconcile'
import {
	CHECKOUT_ASYNC_PAYMENT_SUCCEEDED_EVENT,
	CheckoutAsyncPaymentSucceeded,
} from '@/inngest/events/checkout-async-payment'
import {
	INVOICE_SHORTFALL_RECONCILE_EVENT,
	InvoiceShortfallReconcile,
} from '@/inngest/events/invoice-shortfall'
import {
	PURCHASE_DISPUTE_CLOSED_EVENT,
	PURCHASE_DISPUTE_OPENED_EVENT,
	type PurchaseDisputeClosed,
	type PurchaseDisputeOpened,
} from '@coursebuilder/commerce/dispute-events'
import {
	LESSON_COMPLETED_EVENT,
	LessonCompleted,
} from '@/inngest/events/lesson-completed'
import {
	NO_PROGRESS_MADE_EVENT,
	NoProgressMade,
} from '@/inngest/events/no-progress-made-event'
import {
	OAUTH_PROVIDER_ACCOUNT_LINKED_EVENT,
	OauthProviderAccountLinked,
} from '@/inngest/events/oauth-provider-account-linked'
import {
	POSTMARK_WEBHOOK_EVENT,
	PostmarkWebhook,
} from '@/inngest/events/postmark-webhook'
import {
	SKILL_CHANGELOG_PUBLISHED_EVENT,
	SkillChangelogPublished,
} from '@/inngest/events/skill-changelog'
import {
	CONTACT_UNSUBSCRIBED_EVENT,
	type ContactUnsubscribed,
} from '@/inngest/events/contact-unsubscribed'
import {
	COHORT_UPDATES_STOP_REQUESTED_EVENT,
	type CohortUpdatesStopRequested,
} from './events/cohort-updates-stop'
import {
	EMAIL_PREFERENCE_CHANGE_REQUESTED_EVENT,
	type EmailPreferenceChangeRequested,
} from '@/inngest/events/email-preference-change'
import {
	SKILLS_COURSE_LESSON_ONE_RECOVERY_REQUESTED_EVENT,
	SKILLS_NEWSLETTER_SUBSCRIBED_EVENT,
	type SkillsCourseLessonOneRecoveryRequested,
	type SkillsNewsletterSubscribed,
	type OwnedSkillsNewsletterSubscribed,
} from '@/inngest/events/skills-newsletter'
import {
	WORKSHOP_INTEREST_REQUESTED_EVENT,
	type WorkshopInterestRequested,
} from '@/inngest/events/workshop-interest'
import {
	INTEREST_FACT_REQUESTED_EVENT,
	type InterestFactRequested,
} from '@/inngest/events/interest-fact'
import {
	TYPESENSE_POPULARITY_SYNC_REQUESTED_EVENT,
	TypesensePopularitySyncRequested,
} from '@/inngest/events/typesense-popularity'
import {
	TYPESENSE_VIDEO_FACTS_RECONCILE_REQUESTED_EVENT,
	type TypesenseVideoFactsReconcileRequested,
} from '@/inngest/events/typesense-video-facts'
import {
	CONTACT_SYNC_RETRY_EVENT,
	DROVR_CONTACT_PROFILE_SYNC_EVENT,
	DROVR_CONTACT_SYNC_BACKFILL_EVENT,
	DROVR_EVENTS_DELIVER_BULK_EVENT,
	DROVR_EVENTS_DELIVER_EVENT,
	DROVR_OUTBOX_REPLAY_REQUESTED_EVENT,
	DROVR_SIGNUP_REQUESTED_EVENT,
	DROVR_CONTACT_OWNERSHIP_REPLAY_EVENT,
} from '@/inngest/events/drovr'
import type {
	DrovrContactProfileSyncRequested,
	DrovrContactSyncBackfillRequested,
	DrovrContactSyncRetryRequested,
	DrovrEventsDeliver,
	DrovrEventsDeliverBulk,
	DrovrSignupRequested,
	DrovrContactOwnershipReplayRequested,
	DrovrOutboxReplayRequested,
} from '@/inngest/events/drovr'
import {
	KIT_DIRECTORY_INGEST_EVENT,
	type KitDirectoryIngest,
} from '@/inngest/events/kit-directory'
import {
	NEWSLETTER_EXIT_CONFIRMED_EVENT,
	type NewsletterExitConfirmed,
} from '@/inngest/events/newsletter-exit'
import {
	NEWSLETTER_VETERANS_ASSIGN_EVENT,
	type NewsletterVeteransAssign,
} from '@/inngest/events/newsletter-veterans'
import { USER_CREATED_EVENT, UserCreated } from '@/inngest/events/user-created'
import {
	VALUE_PATH_ANSWER_SELECTED_EVENT,
	type ValuePathAnswerSelected,
} from '@/inngest/events/value-path'
import {
	VIDEO_ATTACHED_EVENT,
	VIDEO_DETACHED_EVENT,
	VideoAttached,
	VideoDetached,
} from '@/inngest/events/video-attachment'
import {
	CREATE_PPP_CREDIT_COUPONS_FOR_PURCHASERS_EVENT,
	CreatePPPCreditCouponsForPurchasersEvent,
} from '@/inngest/functions/coupon/create-ppp-credit-coupons-for-purchasers'
import {
	GRANT_COUPON_ENTITLEMENTS_EVENT,
	GrantCouponEntitlementsEvent,
} from '@/inngest/functions/coupon/grant-coupon-entitlements'
import { authOptions } from '@/server/auth'
import { EventSchemas, Inngest } from 'inngest'
import {
	COURSE_SYNC_STALE_PREVIEW_EVENT,
	type CourseSyncStalePreviewRequested,
} from './events/course-sync-stale-preview'
import { UTApi } from 'uploadthing/server'

import { CourseBuilderCoreEvents } from '@coursebuilder/core'
import {
	RESOURCE_CHAT_REQUEST_EVENT,
	ResourceChat,
} from '@coursebuilder/core/events/resource-chat'
import {
	NEW_SUBSCRIPTION_CREATED_EVENT,
	NewSubscriptionCreated,
} from '@coursebuilder/core/events/commerce'
import { createInngestMiddleware } from '@coursebuilder/server/create-inngest-middleware'
import type {
	PURCHASE_ADDRESS_SWEEP_REQUESTED_EVENT,
	PURCHASE_OWNER_CHANGED_EVENT,
	PURCHASE_REHOME_REQUESTED_EVENT,
	PurchaseAddressSweepRequested,
	PurchaseOwnerChanged,
	PurchaseRehomeRequested,
} from '@/inngest/events/purchase-owner'
import type {
	PURCHASE_TRANSFERRED_API_EVENT,
	PURCHASE_TRANSFERRED_EVENT,
	PurchaseTransferred,
	PurchaseTransferredApi,
} from '@coursebuilder/core/events/purchase-transfer'
import {
	STRIPE_CHECKOUT_SESSION_COMPLETED_EVENT,
	StripeCheckoutSessionCompleted,
} from '@coursebuilder/core/events/stripe'
import DeepgramProvider from '@coursebuilder/core/providers/deepgram'

import { signedTranscriptionCallbackUrl } from '@/lib/transcription-callback-signature'
import { MockOpenAIProvider } from '@coursebuilder/core/providers/openai'

import {
	ARTWORK_FAL_COMPLETED_EVENT,
	ARTWORK_GENERATION_FAILED_EVENT,
	ArtworkFalCompleted,
	ArtworkGenerationFailed,
	SLACK_ARTWORK_GENERATE_REQUESTED_EVENT,
	SLACK_ARTWORK_PICK_REQUESTED_EVENT,
	SLACK_ARTWORK_REGENERATE_REQUESTED_EVENT,
	SLACK_ARTWORK_RETRY_REQUESTED_EVENT,
	SLACK_ARTWORK_SKIP_REQUESTED_EVENT,
	SlackArtworkGenerateRequested,
	SlackArtworkPickRequested,
	SlackArtworkRegenerateRequested,
	SlackArtworkRetryRequested,
	SlackArtworkSkipRequested,
} from './events/artwork'
import {
	COURSE_SYNC_APPLIED_NOTICE_EVENT,
	type CourseSyncAppliedNoticeRequested,
} from './events/course-sync-applied-notice'
import {
	COURSE_SYNC_POLL_REQUESTED_EVENT,
	type CourseSyncPollRequested,
} from './events/course-sync-poll'
import {
	COHORT_ENTITLEMENT_SYNC_USER_EVENT,
	COHORT_UPDATED_EVENT,
	CohortEntitlementSyncUserPayload,
	CohortUpdatedPayload,
} from './events/cohort-management'
import {
	CONCEPT_SELECTED,
	CONCEPT_TAGS_REQUESTED,
	REQUEST_CONCEPT_SELECTION,
	type ConceptSelected,
	type ConceptTagsRequested,
	type RequestConceptSelection,
} from './events/concepts'
import { OCR_WEBHOOK_EVENT, OcrWebhook } from './events/ocr-webhook'
import {
	RESOURCE_CREATED_EVENT,
	RESOURCE_UPDATED_EVENT,
	ResourceCreated,
	ResourceUpdated,
} from './events/resource-management'
import {
	REQUEST_VIDEO_SPLIT_POINTS,
	type RequestVideoSplitPoints,
} from './events/split_video'
import {
	CREATE_USER_ORGANIZATIONS_EVENT,
	CreateUserOrganizations,
} from './functions/create-user-organization'
import {
	USER_ADDED_TO_COHORT_EVENT,
	USER_ADDED_TO_WORKSHOP_EVENT,
	UserAddedToCohort,
	UserAddedToWorkshop,
} from './functions/discord/add-discord-role-workflow'
import { inngestLogger } from './inngest-logger'
import { inngestTelemetryMiddleware } from './inngest-telemetry-middleware'

// Create a client to send and receive events
import {
	INCLUDED_PRODUCT_ENTITLEMENTS_RETRY_EVENT,
	type IncludedProductEntitlementsRetry,
} from './events/included-product-entitlements'

import {
	EARLY_ACCESS_REVOKE_EVENT,
	type EarlyAccessRevoke,
} from './events/early-access'
import {
	DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT,
	type DefaultCouponExpiryScheduled,
} from './events/default-coupon-expiry'
import {
	TEAM_TELEMETRY_WEEKLY_DIGEST_RUN_EVENT,
	type WeeklyDigestRun,
} from './events/team-telemetry-weekly-digest'

export type Events = {
	[TEAM_TELEMETRY_WEEKLY_DIGEST_RUN_EVENT]: WeeklyDigestRun
	[DEFAULT_COUPON_EXPIRY_SCHEDULED_EVENT]: DefaultCouponExpiryScheduled
	[EARLY_ACCESS_REVOKE_EVENT]: EarlyAccessRevoke
	[INCLUDED_PRODUCT_ENTITLEMENTS_RETRY_EVENT]: IncludedProductEntitlementsRetry
	[USER_CREATED_EVENT]: UserCreated
	[AI_CODING_DICTIONARY_SOURCE_CHANGED_EVENT]: AiCodingDictionarySourceChanged
	[CONTENT_RESOURCE_INDEX_REQUESTED_EVENT]: ContentResourceIndexRequested
	[COURSE_SYNC_APPLIED_NOTICE_EVENT]: CourseSyncAppliedNoticeRequested
	[COURSE_SYNC_POLL_REQUESTED_EVENT]: CourseSyncPollRequested
	[COURSE_SYNC_STALE_PREVIEW_EVENT]: CourseSyncStalePreviewRequested
	[GITHUB_SOURCE_SYNC_REQUESTED_EVENT]: GithubSourceSyncRequested
	[POSTMARK_WEBHOOK_EVENT]: PostmarkWebhook
	[IMAGE_RESOURCE_CREATED_EVENT]: ImageResourceCreated
	[INVOICE_SHORTFALL_RECONCILE_EVENT]: InvoiceShortfallReconcile
	[PURCHASE_DISPUTE_OPENED_EVENT]: PurchaseDisputeOpened
	[PURCHASE_DISPUTE_CLOSED_EVENT]: PurchaseDisputeClosed
	[CHECKOUT_RECONCILE_FULFILL_EVENT]: CheckoutReconcileFulfillRequested
	[CHECKOUT_ASYNC_PAYMENT_SUCCEEDED_EVENT]: CheckoutAsyncPaymentSucceeded
	[RESOURCE_CHAT_REQUEST_EVENT]: ResourceChat
	[EMAIL_SEND_BROADCAST]: EmailSendBroadcast
	[OCR_WEBHOOK_EVENT]: OcrWebhook
	[CONCEPT_TAGS_REQUESTED]: ConceptTagsRequested
	[REQUEST_CONCEPT_SELECTION]: RequestConceptSelection
	[CONCEPT_SELECTED]: ConceptSelected
	[REQUEST_VIDEO_SPLIT_POINTS]: RequestVideoSplitPoints
	[LESSON_COMPLETED_EVENT]: LessonCompleted
	[OAUTH_PROVIDER_ACCOUNT_LINKED_EVENT]: OauthProviderAccountLinked
	[NO_PROGRESS_MADE_EVENT]: NoProgressMade
	[STRIPE_CHECKOUT_SESSION_COMPLETED_EVENT]: StripeCheckoutSessionCompleted
	[CREATE_USER_ORGANIZATIONS_EVENT]: CreateUserOrganizations
	[NEW_SUBSCRIPTION_CREATED_EVENT]: NewSubscriptionCreated
	[VIDEO_ATTACHED_EVENT]: VideoAttached
	[VIDEO_DETACHED_EVENT]: VideoDetached
	[PURCHASE_TRANSFERRED_EVENT]: PurchaseTransferred
	[PURCHASE_TRANSFERRED_API_EVENT]: PurchaseTransferredApi
	[PURCHASE_OWNER_CHANGED_EVENT]: PurchaseOwnerChanged
	[PURCHASE_REHOME_REQUESTED_EVENT]: PurchaseRehomeRequested
	[PURCHASE_ADDRESS_SWEEP_REQUESTED_EVENT]: PurchaseAddressSweepRequested
	[ENSURE_PERSONAL_ORGANIZATION_EVENT]: EnsurePersonalOrganization
	[USER_ADDED_TO_COHORT_EVENT]: UserAddedToCohort
	[USER_ADDED_TO_WORKSHOP_EVENT]: UserAddedToWorkshop
	[COHORT_UPDATED_EVENT]: { data: CohortUpdatedPayload }
	[COHORT_ENTITLEMENT_SYNC_USER_EVENT]: {
		data: CohortEntitlementSyncUserPayload
	}
	[GRANT_COUPON_ENTITLEMENTS_EVENT]: GrantCouponEntitlementsEvent
	[GRANT_COUPON_ENTITLEMENTS_FOR_PURCHASE_EVENT]: GrantCouponEntitlementsForPurchase
	[GRANT_LEGEND_DISCORD_ROLE_EVENT]: GrantLegendDiscordRole
	[POST_PURCHASE_DISCORD_ROLE_REQUESTED_EVENT]: PostPurchaseDiscordRoleRequested
	[POST_PURCHASE_WELCOME_EMAIL_REQUESTED_EVENT]: PostPurchaseWelcomeEmailRequested
	[CREATE_PPP_CREDIT_COUPONS_FOR_PURCHASERS_EVENT]: CreatePPPCreditCouponsForPurchasersEvent
	[RESOURCE_CREATED_EVENT]: ResourceCreated
	[RESOURCE_UPDATED_EVENT]: ResourceUpdated
	'commerce/coupon-batches.wake': { data: Record<string, never> }
	[SKILL_CHANGELOG_PUBLISHED_EVENT]: SkillChangelogPublished
	[SKILLS_NEWSLETTER_SUBSCRIBED_EVENT]:
		| SkillsNewsletterSubscribed
		| OwnedSkillsNewsletterSubscribed
	[SKILLS_COURSE_LESSON_ONE_RECOVERY_REQUESTED_EVENT]: SkillsCourseLessonOneRecoveryRequested
	[CONTACT_UNSUBSCRIBED_EVENT]: ContactUnsubscribed
	[EMAIL_PREFERENCE_CHANGE_REQUESTED_EVENT]: EmailPreferenceChangeRequested
	[COHORT_UPDATES_STOP_REQUESTED_EVENT]: CohortUpdatesStopRequested
	[WORKSHOP_INTEREST_REQUESTED_EVENT]: WorkshopInterestRequested
	[INTEREST_FACT_REQUESTED_EVENT]: InterestFactRequested
	[TYPESENSE_POPULARITY_SYNC_REQUESTED_EVENT]: TypesensePopularitySyncRequested
	[TYPESENSE_VIDEO_FACTS_RECONCILE_REQUESTED_EVENT]: TypesenseVideoFactsReconcileRequested
	[SLACK_ARTWORK_GENERATE_REQUESTED_EVENT]: SlackArtworkGenerateRequested
	[SLACK_ARTWORK_REGENERATE_REQUESTED_EVENT]: SlackArtworkRegenerateRequested
	[SLACK_ARTWORK_PICK_REQUESTED_EVENT]: SlackArtworkPickRequested
	[SLACK_ARTWORK_SKIP_REQUESTED_EVENT]: SlackArtworkSkipRequested
	[SLACK_ARTWORK_RETRY_REQUESTED_EVENT]: SlackArtworkRetryRequested
	[ARTWORK_FAL_COMPLETED_EVENT]: ArtworkFalCompleted
	[ARTWORK_GENERATION_FAILED_EVENT]: ArtworkGenerationFailed
	[VALUE_PATH_ANSWER_SELECTED_EVENT]: ValuePathAnswerSelected
	[DROVR_EVENTS_DELIVER_EVENT]: DrovrEventsDeliver
	[DROVR_EVENTS_DELIVER_BULK_EVENT]: DrovrEventsDeliverBulk
	[DROVR_SIGNUP_REQUESTED_EVENT]: DrovrSignupRequested
	[DROVR_CONTACT_OWNERSHIP_REPLAY_EVENT]: DrovrContactOwnershipReplayRequested
	[DROVR_OUTBOX_REPLAY_REQUESTED_EVENT]: DrovrOutboxReplayRequested
	[DROVR_CONTACT_PROFILE_SYNC_EVENT]: DrovrContactProfileSyncRequested
	[DROVR_CONTACT_SYNC_BACKFILL_EVENT]: DrovrContactSyncBackfillRequested
	[CONTACT_SYNC_RETRY_EVENT]: DrovrContactSyncRetryRequested
	[KIT_DIRECTORY_INGEST_EVENT]: KitDirectoryIngest
	[NEWSLETTER_VETERANS_ASSIGN_EVENT]: NewsletterVeteransAssign
	[NEWSLETTER_EXIT_CONFIRMED_EVENT]: NewsletterExitConfirmed
	// Operator lever: fire one learner-flow reconcile outside the hourly cron.
	'subscriber_funnel.reconciler_run_requested': {
		data: { requestedBy?: string; reason?: string }
	}
}

const callbackBase =
	env.NODE_ENV === 'production' ? env.UPLOADTHING_URL : env.NEXT_PUBLIC_URL

const commerceIdentity: typeof rawCourseBuilderAdapter = provisionedIdentity

const middleware = createInngestMiddleware({
	// Checkout and invoice handlers mint users outside Auth.js. Use the same
	// lazy app identity boundary as magic links, not the bare database adapter.
	db: commerceIdentity,
	siteRootUrl: env.NEXT_PUBLIC_URL,
	mediaUploadProvider: new UTApi(),
	// Only the resource-chat workflow calls this, and nothing sends its event.
	openaiProvider: MockOpenAIProvider,
	partyProvider,
	transcriptProvider: DeepgramProvider({
		apiKey: env.DEEPGRAM_API_KEY,
		callbackUrl: `${callbackBase}/api/coursebuilder/webhook/deepgram`,
		getCallbackUrl: signedTranscriptionCallbackUrl(env.NEXTAUTH_SECRET),
	}),
	paymentProvider: stripeProvider,
	emailProvider,
	notificationProvider: slackProvider,
	getAuthConfig: () => authOptions,
})

export const inngest = new Inngest({
	id: env.NEXT_PUBLIC_APP_NAME,
	logger: inngestLogger,
	middleware: [middleware, inngestTelemetryMiddleware],
	schemas: new EventSchemas().fromRecord<Events & CourseBuilderCoreEvents>(),
})
