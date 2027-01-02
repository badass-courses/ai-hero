import { skipPreviewEffect } from '@/lib/preview-effects'
import { withSignedMuxSrt } from '@/inngest/functions/add-srt-to-mux-asset'
import { aiCodingDictionaryIndex } from '@/inngest/functions/ai-coding-dictionary-index'
import { archivePurchaseReconciliation } from '@/inngest/functions/archive-purchase-reconciliation'
import { claimAccessRepair } from '@/inngest/functions/claim-access-repair'
import { c5PurchaseDecision } from '@/inngest/functions/c5-purchase-decision'
import { generateArtwork } from '@/inngest/functions/artwork/generate-artwork'
import { notifyOnPostCreated } from '@/inngest/functions/artwork/notify-on-post-created'
import { pickVariant } from '@/inngest/functions/artwork/pick-variant'
import { retryHandler } from '@/inngest/functions/artwork/retry-handler'
import { skipNotification } from '@/inngest/functions/artwork/skip-notification'
import { addPurchasesConvertkit } from '@/inngest/functions/convertkit/add-purchased-convertkit'
import { addSubscriptionRoleDiscord } from '@/inngest/functions/discord/add-subscription-discord-role'
import { discordAccountLinked } from '@/inngest/functions/discord/discord-account-linked'
import { removePurchaseRoleDiscord } from '@/inngest/functions/discord/remove-purchase-role-discord'
import { emailSendBroadcast } from '@/inngest/functions/email-send-broadcast'
import { ensurePersonalOrganizationWorkflow } from '@/inngest/functions/ensure-personal-organization'
import { userSignupAdminEmail } from '@/inngest/functions/notify/creator/user-signup'
import { postmarkWebhook } from '@/inngest/functions/postmark/postmarks-webhooks-handler'
import { refundEntitlements } from '@/inngest/functions/refund/refund-entitlements'
import {
	purchaseDisputeClosed,
	purchaseDisputeOpened,
} from '@/inngest/functions/disputes/purchase-dispute-access'
import { sendWorkshopAccessEmails } from '@/inngest/functions/send-workshop-access-emails'
import { teamPurchaseFulfillmentWorkflow } from '@/inngest/functions/team-purchase-fulfillment-workflow'
import { userCreated } from '@/inngest/functions/user-created'
import { inngest } from '@/inngest/inngest.server'

import { courseBuilderCoreFunctions } from '@coursebuilder/server'

import {
	calendarSync,
	handleRefundAndRemoveFromCalendar,
} from './functions/calendar-sync'
import { cohortEntitlementSyncUser } from './functions/cohort-entitlement-sync-user'
import { cohortEntitlementSyncWorkflow } from './functions/cohort-entitlement-sync-workflow'
import { cohortReminderBroadcast } from './functions/cohort-reminder-broadcast'
import { getOrCreateConcept } from './functions/concepts/get-or-create-tag'
import { contentReadRetention } from './functions/content-read-retention'
import { testPrincipalReaper } from './functions/test-principal-reaper'
import { contentResourceIndexRequested } from './functions/content-resource-index'
import { courseSyncAppliedNotice } from './functions/course-sync-applied-notice'
import { courseSyncDetectionPoller } from './functions/course-sync-detection-poller'
import { courseSyncStalePreview } from './functions/course-sync-stale-preview'
import { courseSyncPollScheduler } from './functions/course-sync-poll-scheduler'
import {
	drovrEventsDeliver,
	drovrEventsDeliverBulk,
} from './functions/drovr-events-deliver'
import { drovrContactProfileSync } from './functions/drovr-contact-profile-sync'
import { drovrContactSyncBackfill } from './functions/drovr-contact-sync-backfill'
import { drovrContactSyncRetry } from './functions/drovr-contact-sync-retry'
import { drovrContactSyncReconcile } from './functions/drovr-contact-sync-reconcile'
import { waitingProfiles } from './functions/waiting-profiles'
import { drovrProfileRestatementSweep } from './functions/drovr-profile-restatement-sweep'
import { drovrOwnerBirthGuard } from './functions/drovr-owner-birth-guard'
import { drovrSuppressionPull } from './functions/drovr-suppression-pull'
import { drovrEvergreenSender } from './functions/drovr-evergreen-sender'
import { couponBatchAlarms, couponBatchDrain } from './functions/coupon-batch-drain'
import { drovrSignupDeliver } from './functions/drovr-signup-deliver'
import { drovrContactOwnershipReplay } from './functions/drovr-contact-ownership-replay'
import { drovrOutboxReplay } from './functions/drovr-outbox-replay'
import { kitDirectoryIngest } from './functions/kit-directory-ingest'
import { lessonTranscriptReady } from './functions/lesson-transcript-ready'
import { newsletterVeteransAssign } from './functions/newsletter-veterans'
import { newsletterExitReplay } from './functions/newsletter-exit-replay'
import { newsletterPurchaseExitProof } from './functions/newsletter-purchase-exit-proof'
import { createPPPCreditCouponsForPurchasers } from './functions/coupon/create-ppp-credit-coupons-for-purchasers'
import { grantCouponEntitlements } from './functions/coupon/grant-coupon-entitlements'
import { grantCouponEntitlementsForPurchase } from './functions/coupon/grant-coupon-entitlements-for-purchase'
import {
	invalidateDefaultCouponOnExpiry,
	sweepDefaultCouponExpiries,
} from './functions/coupon/invalidate-default-coupon-on-expiry'
import { createUserOrganizations } from './functions/create-user-organization'
import { syncGithubSourcedPosts } from './functions/sync-github-sourced-posts'
import { googleAdsConversionUpload } from './functions/google-ads-conversion-upload'
import { invoiceShortfallReconciliation } from './functions/invoice-shortfall-reconciliation'
import {
	checkoutReconcileFulfill,
	checkoutReconcilerSweep,
} from './functions/checkout-reconciler'
import { checkoutAsyncPaymentFulfill } from './functions/checkout-async-payment'
import { guardUnpaidCheckoutCompletion } from '@/lib/checkout-reconcile/delayed-payment'
import { STRIPE_CHECKOUT_HANDLER_ID } from '@/lib/checkout-reconcile/fulfill'
import { log } from '@/server/logger'
import { teamTelemetryWeeklyDigest } from './functions/team-telemetry-weekly-digest'
import { teamInvoiceExpiry } from './functions/team-invoice-expiry'
import { addDiscordRoleWorkflow } from './functions/discord/add-discord-role-workflow'
import { grantLegendDiscordRole } from './functions/discord/grant-legend-discord-role'
import { eventReminderBroadcast } from './functions/event-reminder-broadcast'
import { postEventPurchase } from './functions/post-event-purchase'
import { postPurchaseDiscordRole } from './functions/post-purchase-discord-role'
import { postPurchaseWelcomeEmail } from './functions/post-purchase-welcome-email'
import { closeOtherCheckoutsAfterPurchase } from './functions/close-other-checkouts'
import { postPurchaseWorkflow } from './functions/post-purchase-workflow'
import { includedProductEntitlementsRetry } from './functions/included-product-entitlements-retry'
import { countPaidCouponUse } from './functions/count-paid-coupon-use'
import {
	apiProductTransferWorkflow,
	productTransferWorkflow,
} from './functions/product-transfer-workflow'
import {
	buyerPurchaseBenefitFollowup,
	teamSeatRedemptionBenefitFollowup,
} from './functions/purchase-benefit-followup'
import { sendLiveEventWelcomeEmail } from './functions/send-live-event-welcome-email'
import { shortlinkAttribution } from './functions/shortlink-attribution'
import { signupAttribution } from './functions/signup-attribution'
import { skillChangelogBroadcast } from './functions/skill-changelog-broadcast'
import { skillsCourseLessonOneRecovery } from './functions/skills-course-lesson-one-recovery'
import { drovrSignupConfirmationMetrics } from './functions/drovr-signup-confirmation-metrics'
import { skillsNewsletterConfirmationReconciler } from './functions/skills-newsletter-confirmation-reconciler'
import { skillsNewsletterPathEntry } from './functions/skills-newsletter-path-entry'
import { emailCourseShadowAnswer } from './functions/email-course-shadow-answer'
import { captureContactUnsubscribed } from './functions/capture-contact-unsubscribed'
import { applyCohortUpdatesStopFunction } from './functions/apply-cohort-updates-stop'
import { applyEmailPreferenceChangeFunction } from './functions/apply-email-preference-change'
import { denyRestrictedClaimMarketing, sweepRestrictedClaims } from './functions/deny-restricted-claim'
import { capturePurchaseContactEvent } from './functions/capture-purchase-contact-event'
import {
	rehomePurchaseContactEvent,
	performPurchaseRehome,
	reconcilePurchaseOwnerFacts,
} from './functions/rehome-purchase-contact-event'
import { sweepPurchaseOwnerAddress } from './functions/sweep-purchase-owner-address'
import { captureTeamSeatContactEvent } from './functions/capture-team-seat-contact-event'
import { workshopInterestSync } from './functions/workshop-interest-sync'
import { interestFactRecord } from './functions/interest-fact-record'
import { computeVideoSplitPoints } from './functions/split_video'
import { persistPurchaseGeo } from './functions/persist-purchase-geo'
import { stripeSubscriptionCheckoutSessionComplete } from './functions/stripe/event-subscription-checkout-session-completed'
import { typesensePopularitySync } from './functions/typesense-popularity-sync'
import { typesenseVideoFactsReconcile } from './functions/typesense-video-facts-reconcile'
import { learnerFlowReconciler } from './functions/learner-flow-reconciler'
import { valuePathEmailExecutor } from './functions/value-path-email-executor'

// Vercel Preview/Development deployments auto-register into Inngest's shared
// branch environment, which runs every cron in this list against the
// production database (they share DATABASE_URL) without production-only
// secrets. Registering an empty manifest from those deployments archives the
// branch environment's functions instead. VERCEL_ENV is unset in local dev,
// so the Inngest dev server still sees the full list.
const isVercelNonProduction =
	process.env.VERCEL_ENV !== undefined &&
	process.env.VERCEL_ENV !== 'production'

const coreFunctions = courseBuilderCoreFunctions.map(withSignedMuxSrt)

const allFunctions = [
	...coreFunctions.map(({ config, trigger, handler }) =>
		inngest.createFunction(
			config,
			trigger,
			// A bank-transfer checkout completes unpaid; record it instead of
			// failing on the missing charge. `checkoutAsyncPaymentFulfill` runs
			// when the money lands.
			config.id === STRIPE_CHECKOUT_HANDLER_ID
				? guardUnpaidCheckoutCompletion(handler, (attrs) =>
						log.info('checkout.awaiting_payment', attrs),
					)
				: handler,
		),
	),
	userCreated,
	userSignupAdminEmail,
	aiCodingDictionaryIndex,
	lessonTranscriptReady,
	postmarkWebhook,
	archivePurchaseReconciliation,
	emailSendBroadcast,
	getOrCreateConcept,
	computeVideoSplitPoints,
	discordAccountLinked,
	addSubscriptionRoleDiscord,
	removePurchaseRoleDiscord,
	postPurchaseWorkflow,
	countPaidCouponUse,
	closeOtherCheckoutsAfterPurchase,
	includedProductEntitlementsRetry,
	teamPurchaseFulfillmentWorkflow,
	postPurchaseDiscordRole,
	postPurchaseWelcomeEmail,
	buyerPurchaseBenefitFollowup,
	teamSeatRedemptionBenefitFollowup,
	productTransferWorkflow,
	apiProductTransferWorkflow,
	cohortEntitlementSyncWorkflow,
	cohortEntitlementSyncUser,
	addPurchasesConvertkit,
	stripeSubscriptionCheckoutSessionComplete,
	persistPurchaseGeo,
	createUserOrganizations,
	ensurePersonalOrganizationWorkflow,
	addDiscordRoleWorkflow,
	grantLegendDiscordRole,
	sendWorkshopAccessEmails,
	refundEntitlements,
	purchaseDisputeOpened,
	purchaseDisputeClosed,
	grantCouponEntitlements,
	grantCouponEntitlementsForPurchase,
	sweepDefaultCouponExpiries,
	invalidateDefaultCouponOnExpiry,
	createPPPCreditCouponsForPurchasers,
	calendarSync,
	postEventPurchase,
	handleRefundAndRemoveFromCalendar,
	sendLiveEventWelcomeEmail,
	shortlinkAttribution,
	signupAttribution,
	eventReminderBroadcast,
	cohortReminderBroadcast,
	contentReadRetention,
	testPrincipalReaper,
	contentResourceIndexRequested,
	courseSyncAppliedNotice,
	courseSyncDetectionPoller,
	courseSyncStalePreview,
	courseSyncPollScheduler,
	typesensePopularitySync,
	typesenseVideoFactsReconcile,
	valuePathEmailExecutor,
	learnerFlowReconciler,
	drovrEventsDeliver,
	drovrEventsDeliverBulk,
	drovrEvergreenSender,
	couponBatchDrain,
	couponBatchAlarms,
	drovrContactProfileSync,
	drovrContactSyncReconcile,
	waitingProfiles,
	drovrProfileRestatementSweep,
	drovrOwnerBirthGuard,
	// Off means not registered, so it costs no runs.
	...(process.env.AIH_DROVR_SUPPRESSION_PULL_ENABLED === 'true'
		? [drovrSuppressionPull]
		: []),
	drovrContactSyncBackfill,
	drovrContactSyncRetry,
	drovrSignupDeliver,
	drovrContactOwnershipReplay,
	drovrOutboxReplay,
	kitDirectoryIngest,
	newsletterVeteransAssign,
	newsletterExitReplay,
	newsletterPurchaseExitProof,
	googleAdsConversionUpload,
	invoiceShortfallReconciliation,
	claimAccessRepair,
	checkoutReconcilerSweep,
	checkoutReconcileFulfill,
	checkoutAsyncPaymentFulfill,
	c5PurchaseDecision,
	teamInvoiceExpiry,
	teamTelemetryWeeklyDigest,
	syncGithubSourcedPosts,
	skillChangelogBroadcast,
	skillsNewsletterPathEntry,
	skillsCourseLessonOneRecovery,
	emailCourseShadowAnswer,
	capturePurchaseContactEvent,
	denyRestrictedClaimMarketing,
	sweepRestrictedClaims,
	rehomePurchaseContactEvent,
	performPurchaseRehome,
	reconcilePurchaseOwnerFacts,
	sweepPurchaseOwnerAddress,
	captureTeamSeatContactEvent,
	captureContactUnsubscribed,
	applyCohortUpdatesStopFunction,
	applyEmailPreferenceChangeFunction,
	workshopInterestSync,
	interestFactRecord,
	skillsNewsletterConfirmationReconciler,
	drovrSignupConfirmationMetrics,
	notifyOnPostCreated,
	generateArtwork,
	pickVariant,
	skipNotification,
	retryHandler,
]

export const inngestConfig = {
	client: inngest,
	functions: skipPreviewEffect('Inngest functions') || isVercelNonProduction ? [] : allFunctions,
}
