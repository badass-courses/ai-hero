import { createEnv } from '@t3-oss/env-nextjs'
import { z } from 'zod'
import { parseNewsletterExitFlag } from './lib/subscriber-marketing/newsletter-exit-flags.mjs'

import { previewDeploymentOrigin } from './lib/preview-deployment.mjs'

const previewOrigin = typeof window === 'undefined' ? previewDeploymentOrigin() : undefined

const newsletterExitFlag = z.string().optional().transform(value => parseNewsletterExitFlag(value) ? 'true' : 'false')

const integrationTokenKeySchema = z.string().refine((value) => {
	try {
		const decoded = atob(value)
		return decoded.length === 32 && btoa(decoded) === value
	} catch {
		return false
	}
}, 'INTEGRATION_TOKEN_KEY must be 32 bytes encoded as base64').optional()

// Validate this secret when present even if general env validation is skipped
// for a build. Also reject a present empty key before emptyStringAsUndefined.
integrationTokenKeySchema.parse(process.env.INTEGRATION_TOKEN_KEY)

export const env = createEnv({
	/**
	 * Specify your server-side environment variables schema here. This way you can ensure the app
	 * isn't built with invalid env vars.
	 */
	server: {
		STRIPE_SECRET_TOKEN: z.string(),
		STRIPE_WEBHOOK_SECRET: z.string(),
		COURSEBUILDER_URL: z.preprocess(
			// This makes Vercel deployments not fail if you don't set NEXTAUTH_URL
			// Since NextAuth.js automatically uses the VERCEL_URL if present.
			(str) =>
				previewOrigin ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL
					? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
					: str),
			// VERCEL_URL doesn't include `https` so it cant be validated as a URL
			process.env.VERCEL_PROJECT_PRODUCTION_URL ? z.string() : z.string(),
		),
		DATABASE_URL: z
			.string()
			.url()
			.refine(
				(str) => !str.includes('YOUR_MYSQL_URL_HERE'),
				'You forgot to change the default URL',
			),
		NODE_ENV: z
			.enum(['development', 'test', 'production'])
			.default('development'),
		NEXTAUTH_SECRET:
			process.env.NODE_ENV === 'production'
				? z.string()
				: z.string().optional(),
		PERSONAL_ACCESS_TOKEN_SECRET:
			process.env.NODE_ENV === 'production'
				? z.string().min(1)
				: z.string().min(1).optional(),
		NEXTAUTH_URL: z.preprocess(
			// This makes Vercel deployments not fail if you don't set NEXTAUTH_URL
			// Since NextAuth.js automatically uses the VERCEL_URL if present.
			(str) =>
				previewOrigin ?? (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : str),
			// VERCEL_URL doesn't include `https` so it cant be validated as a URL
			process.env.VERCEL ? z.string() : z.string(),
		),
		OPENAI_API_KEY: z.string(),
		AI_GATEWAY_API_KEY: z.string().optional(),
		REPLICATE_API_KEY: z.string().optional(),
		ANTHROPIC_API_KEY: z.string().optional(),
		INNGEST_EVENT_KEY: z.string(),
		INNGEST_SIGNING_KEY: z.string(),
		// Bearer secret for /api/revalidate only; never the Inngest key (sec-20261111-008).
		REVALIDATE_SECRET: z.string().min(32).optional(),
		AI_CODING_DICTIONARY_WEBHOOK_SECRET: z.string().optional(),
		GITHUB_SOURCE_WEBHOOK_SECRET: z.string().optional(),
		MUX_SECRET_KEY: z.string(),
		MUX_ACCESS_TOKEN_ID: z.string(),
		MUX_DATA_TOKEN_ID: z.string().optional(),
		MUX_DATA_TOKEN_SECRET: z.string().optional(),
		// Mux dashboard deep links ("Open in Mux ↗" in the cms video surfaces):
		// both must be set for `VideoDetail.muxHref` to be built server-side;
		// unset → the link is simply hidden (honest degradation).
		MUX_ORGANIZATION_ID: z.string().optional(),
		MUX_ENVIRONMENT_ID: z.string().optional(),
		STATS_ANALYTICS_PROPERTY_ID: z.string().optional(),
		GOOGLE_ANALYTICS_CLIENT_EMAIL: z.string().optional(),
		GOOGLE_ANALYTICS_PRIVATE_KEY: z.string().optional(),
		YOUTUBE_OAUTH_CLIENT_ID: z.string().optional(),
		YOUTUBE_OAUTH_CLIENT_SECRET: z.string().optional(),
		DROPBOX_APP_KEY: z.string().optional(),
		DROPBOX_APP_SECRET: z.string().optional(),
		DROPBOX_OAUTH_REDIRECT_URI: z.string().url().optional(),
		// Production only: previews share the database. Reject invalid keys at build/start.
		INTEGRATION_TOKEN_KEY: integrationTokenKeySchema,
		DROPBOX_SYNC_SHARED_FOLDER_ID: z.string().optional(),
		DROPBOX_SYNC_ALLOWED_ROOT: z.string().optional(),
		// URL shape is checked when the individual binding polls, not at app import.
		// Crash Course still uses the same z.string().url() check there.
		DROPBOX_SYNC_SHARED_LINK: z.string().optional(),
		DROPBOX_SYNC_SHARED_LINK_COHORT_005: z.string().optional(),
		COURSE_SYNC_SNAPSHOT_BUCKET: z.string().optional(),
		COURSE_SYNC_STAGE_TOKEN: z.string().min(24).optional(),
		COURSE_SYNC_WORKER_TOKEN: z.string().min(24).optional(),
		COURSE_SYNC_OPERATOR_TOKEN: z.string().min(24).optional(),
		VERCEL_TEAM_ID: z.string().optional(),
		STATS_STRIPE_API_KEY: z.string().optional(),
		OPENAI_MODEL_ID: z.string(),
		UPSTASH_REDIS_REST_URL: z.string(),
		UPSTASH_REDIS_REST_TOKEN: z.string(),
		DEEPGRAM_API_KEY: z.string(),
		UPLOADTHING_URL: z.string(),
		POSTMARK_API_KEY: z.string(),
		POSTMARK_WEBHOOK_SECRET: z.string(),
		GITHUB_CLIENT_ID: z.string().optional(),
		GITHUB_CLIENT_SECRET: z.string().optional(),
		TWITTER_CLIENT_ID: z.string().optional(),
		TWITTER_CLIENT_SECRET: z.string().optional(),
		RESEND_API_KEY: z.string().optional(),
		AWS_REGION: z.string().optional(),
		AWS_ACCESS_KEY_ID: z.string().optional(),
		AWS_SECRET_ACCESS_KEY: z.string().optional(),
		AWS_BUCKET_NAME: z.string().optional(),
		CONVERTKIT_API_SECRET: z.string(),
		CONVERTKIT_API_KEY: z.string(),
		CONVERTKIT_SIGNUP_FORM: z.union([z.string(), z.number()]),
		EMAIL_SERVER_HOST: z.string().optional(),
		EMAIL_SERVER_PORT: z.coerce.number().optional(),
		POSTMARK_KEY: z.string().optional(),
		SLACK_TOKEN: z.string().optional(),
		SLACK_SIGNING_SECRET: z.string().optional(),
		SLACK_DEFAULT_CHANNEL_ID: z.string().optional(),
		COURSE_SYNC_SLACK_CHANNEL_ID: z.string().optional(),
		SLACK_CONTENT_BOT_TOKEN: z.string().optional(),
		SLACK_CONTENT_BOT_SIGNING_SECRET: z.string().optional(),
		SLACK_CONTENT_CHANNEL_ID: z.string().optional(),
		FAL_API_KEY: z.string().optional(),
		FAL_LORA_URL: z.string().optional(),
		DISCORD_CLIENT_SECRET: z.string().optional(),
		DISCORD_BOT_TOKEN: z.string().optional(),
		DISCORD_GUILD_ID: z.string().optional(),
		DISCORD_MEMBER_ROLE_ID: z.string().optional(),
		DISCORD_SUBSCRIBER_ROLE_ID: z.string().optional(),
		DISCORD_PURCHASER_ROLE_ID: z.string().optional(),
		DISCORD_COHORT_001_ROLE_ID: z.string().optional(),
		DISCORD_CLIENT_ID: z.string().optional(),
		CLOUDINARY_API_KEY: z.string(),
		CLOUDINARY_API_SECRET: z.string(),
		PINECONE_API_KEY: z.string().optional(),
		AXIOM_TOKEN: z.string().optional(),
		AXIOM_ORG_ID: z.string().optional(),
		// New magic-link recipients only; enabled exclusively by the string 'true'.
		AIH_EMAIL_VALIDATION_ENABLED: z.string().optional(),
		// Comma-separated coupon batch prefixes excluded from newsletter entry.
		MARKETING_RESTRICTED_BATCH_PREFIXES: z.string().optional(),
		DROVR_SHADOW_INGEST_URL: z.string().url().optional(),
		// drovr's API origin for the /unsubscribe page (GET /unsubscribe/state,
		// POST /unsubscribe). Optional: the page falls back to the origin of
		// DROVR_SHADOW_INGEST_URL. No secret; the token is the credential.
		DROVR_API_BASE_URL: z.string().url().optional(),
		DROVR_API_KEY_ORG_AIHERO: z.string().min(1).optional(),
		// Private: the frozen Kit daily signups behind /admin/analytics through
		// 2026-10-29. Parsed by newsletter-signups.ts; unset or invalid reads
		// those days as unavailable, never 0.
		AIH_KIT_SIGNUPS_HISTORY_JSON: z.string().optional(),
		// drovr-owned double opt-in (#55). Comma list of Kit form ids, each on
		// for everyone (`9376133`) or for an address allowlist
		// (`9376133:a@example.com|b@example.com`). Unset: Kit's path, unchanged.
		DROVR_DOI_FORMS: z.string().optional(),
		// Default off. Persisted DOI intake uses drovr consent, never Kit checks.
		// The legacy-only Kit poll remains until its cohort is retired.
		AIH_CONFIRM_RECONCILER_OFF_KIT_ENABLED: z.string().optional(),
		AIH_DROVR_CONFIRMATION_METRICS_ENABLED: z.string().optional(),
		// "true" verifies Kit preference and unsubscribe links against the local
		// contact directory and reads preference state locally, with Kit out of
		// the request path. Off keeps the Kit-backed reads.
		DROVR_EXECUTOR_TOKEN: z.string().min(16).optional(),
		// Required: signs value-path, answer-page and recovery tokens. There is no
		// fallback, so a deploy without it fails at boot (sec-037).
		AI_HERO_VALUE_PATH_TOKEN_SECRET: z.string().min(16),
		// drovr #36T link tests mint throwaway principals with this; never the
		// executor token. Unset means the endpoint answers 503.
		AIHERO_TEST_PRINCIPAL_TOKEN: z.string().min(32).optional(),
		AIH_DROVR_OWNER_PERCENT: z.coerce.number().min(0).max(100).optional(),
		AIH_DROVR_OWNER_EMAILS: z.string().optional(),
		// Captured-but-held signups (phase 1 split); see drovr-ownership.ts.
		AIH_DROVR_OWNER_HOLD_EMAILS: z.string().optional(),
		AIH_DROVR_EVERGREEN_ENABLED: z.string().optional(),
		// Default off: enable saved-survey interest facts after the drovr gate.
		AIH_DROVR_SURVEY_INTEREST_FACTS_ENABLED: z.string().optional(),
		// Default off: surveys stop subscribing answerers and writing Kit fields.
		// Default on. Off disables optional AI Hero tag/field mirrors, not consent or TT.
		AIH_KIT_MIRROR_WRITES_ENABLED: z.string().optional(),
		// Signed-in Skills enrolment uses the owned contact and drovr consent.
		AIH_ENROLMENT_OFF_KIT_ENABLED: z.string().optional(),
		// Read gated asks from drovr consent and local entry/interest facts. Default off.
		AIH_GATED_ASKS_OFF_KIT_ENABLED: z.string().optional(),
		// Default off. The posted signup form makes no Kit subscribe: a waitlist
		// join is its interest fact, a newsletter ask takes drovr double opt-in.
		// Read only by waitlistOffKitEnabled (lib/cta/interest-facts.ts).
		AIH_WAITLIST_OFF_KIT_ENABLED: z.string().optional(),
		// Default off; retain contact reads until /births rollout proof.
		AIH_DROVR_BIRTH_FEED_ENABLED: z.string().optional(),
		AIH_DROVR_SUPPRESSION_PULL_ENABLED: z.string().optional(),
		// A first look: the most rows the pull may have written in all.
		AIH_DROVR_SUPPRESSION_PULL_LIMIT: z.string().optional(),
		// Stops not to take over from drovr: see drovr-suppression-pull.ts.
		AIH_DROVR_SUPPRESSION_PULL_SKIP: z.string().optional(),
		AIH_PURCHASE_ADDRESS_SWEEP: z.string().optional(),
		// Default off: public subscriber count from drovr's census, not Kit.
		AIH_SUBSCRIBER_COUNT_OWNED_ENABLED: z.string().optional(),
		// Default off. `on` records included-product grants for drovr as
		// entitlement.granted/revoked. Read only by entitlementEventsEnabled
		// (lib/included-product-entitlement-events.ts).
		AIH_ENTITLEMENT_EVENTS_ENABLED: z.string().optional(),
		// Producer before rule; existing-cohort gate stays off until ruling B.
		AIH_SHADOW_NEWSLETTER_EXIT_PRODUCER_READY: newsletterExitFlag,
		AIH_SHADOW_NEWSLETTER_EXIT_RULE_READY: newsletterExitFlag,
		AIH_SHADOW_NEWSLETTER_EXISTING_EXIT_GATE_ENABLED: newsletterExitFlag,
		KIT_SHADOW_NEWSLETTER_EXIT_TAG_ID: z.string().optional(),
		KIT_V4_API_KEY: z.string().optional(),
		KIT_WEBHOOK_SECRET: z.string().optional(),
		LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).optional(),
		GOOG_CREDENTIALS_JSON: z.string().optional(),
		GOOG_CALENDAR_IMPERSONATE_USER: z.string().optional(),
		ZOOM_ACCOUNT_ID: z.string().optional(),
		ZOOM_CLIENT_ID: z.string().optional(),
		ZOOM_CLIENT_SECRET: z.string().optional(),
		ZOOM_WEBHOOK_SECRET_TOKEN: z.string().optional(),
		SUPPORT_WEBHOOK_SECRET: z.string().optional(),
		INBOUND_TRIAGE_HMAC_SECRET: z.string().optional(),
		FRONT_DESK_API_KEY: z.string().optional(),
		// front-desk serves the C5 pricing policy (pricing token) and binding
		// quotes (quotes token); the engine runs in-process. Unset leaves C5
		// held: no C5 price is charged. Other products are unaffected.
		FRONT_DESK_URL: z.string().url().optional(),
		FRONT_DESK_PRICING_TOKEN: z.string().optional(),
		FRONT_DESK_QUOTES_TOKEN: z.string().optional(),
		// C5 emergency override. The normal switch is the c5-pricing-enabled
		// admin flag. "true" closes C5 checkout, display and team invoices
		// whatever the flag says, and never falls back to the legacy price.
		// Any value but "false" closes,
		// so a typo fails closed rather than failing the build.
		AIH_C5_PRICING_DISABLED: z.string().optional(),
		// When paid C5 purchases started saving their pricing decisions, as an
		// ISO-8601 instant. Credit use falls back to purchase history before it.
		// Unset or unreadable holds any buyer whose credit chain has C5 history.
		// Never earlier than the deploy that started saving decisions; later is
		// safe (docs/c5-pricing-runbook.md).
		AIH_C5_DECISION_CUTOVER_AT: z.string().optional(),
		// Optional at startup; token verification and minting fail closed when absent.
		INVOICE_LINK_SECRET: z.string().optional(),
		INVOICE_LINK_TTL_DAYS: z.string().optional(),
	},

	/**
	 * Specify your client-side environment variables schema here. This way you can ensure the app
	 * isn't built with invalid env vars. To expose them to the client, prefix them with
	 * `NEXT_PUBLIC_`.
	 */
	client: {
		NEXT_PUBLIC_APP_NAME: z.string(),
		NEXT_PUBLIC_GOOGLE_ANALYTICS: z.string().optional(),
		NEXT_PUBLIC_GOOGLE_ADS_ID: z.string().optional(),
		NEXT_PUBLIC_URL: z.string(),
		NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME: z.string(),
		NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET: z.string(),
		NEXT_PUBLIC_SUPPORT_EMAIL: z.string(),
		NEXT_PUBLIC_SITE_TITLE: z.string(),
		NEXT_PUBLIC_DISCORD_INVITE_URL: z.string().optional(),
		NEXT_PUBLIC_AXIOM_DATASET: z.string().optional(),
	},

	/**
	 * You can't destruct `process.env` as a regular object in the Next.js edge runtimes (e.g.
	 * middlewares) or client-side so we need to destruct manually.
	 */
	runtimeEnv: {
		STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
		STRIPE_SECRET_TOKEN: process.env.STRIPE_SECRET_TOKEN,
		NEXT_PUBLIC_APP_NAME: process.env.NEXT_PUBLIC_APP_NAME,
		COURSEBUILDER_URL: previewOrigin ?? process.env.COURSEBUILDER_URL,
		DATABASE_URL: process.env.DATABASE_URL,
		NODE_ENV: process.env.NODE_ENV,
		NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
		PERSONAL_ACCESS_TOKEN_SECRET: process.env.PERSONAL_ACCESS_TOKEN_SECRET,
		NEXTAUTH_URL: previewOrigin ?? process.env.NEXTAUTH_URL,
		REPLICATE_API_KEY: process.env.REPLICATE_API_KEY,
		ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
		OPENAI_API_KEY: process.env.OPENAI_API_KEY,
		AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY,
		OPENAI_MODEL_ID: process.env.OPENAI_MODEL_ID,
		INNGEST_EVENT_KEY: process.env.INNGEST_EVENT_KEY,
		INNGEST_SIGNING_KEY: process.env.INNGEST_SIGNING_KEY,
		REVALIDATE_SECRET: process.env.REVALIDATE_SECRET,
		AI_CODING_DICTIONARY_WEBHOOK_SECRET:
			process.env.AI_CODING_DICTIONARY_WEBHOOK_SECRET,
		GITHUB_SOURCE_WEBHOOK_SECRET: process.env.GITHUB_SOURCE_WEBHOOK_SECRET,
		MUX_ACCESS_TOKEN_ID: process.env.MUX_ACCESS_TOKEN_ID,
		MUX_SECRET_KEY: process.env.MUX_SECRET_KEY,
		MUX_DATA_TOKEN_ID: process.env.MUX_DATA_TOKEN_ID,
		MUX_DATA_TOKEN_SECRET: process.env.MUX_DATA_TOKEN_SECRET,
		MUX_ORGANIZATION_ID: process.env.MUX_ORGANIZATION_ID,
		MUX_ENVIRONMENT_ID: process.env.MUX_ENVIRONMENT_ID,
		STATS_ANALYTICS_PROPERTY_ID: process.env.STATS_ANALYTICS_PROPERTY_ID,
		GOOGLE_ANALYTICS_CLIENT_EMAIL: process.env.GOOGLE_ANALYTICS_CLIENT_EMAIL,
		GOOGLE_ANALYTICS_PRIVATE_KEY: process.env.GOOGLE_ANALYTICS_PRIVATE_KEY,
		YOUTUBE_OAUTH_CLIENT_ID: process.env.YOUTUBE_OAUTH_CLIENT_ID,
		YOUTUBE_OAUTH_CLIENT_SECRET: process.env.YOUTUBE_OAUTH_CLIENT_SECRET,
		DROPBOX_APP_KEY: process.env.DROPBOX_APP_KEY,
		DROPBOX_APP_SECRET: process.env.DROPBOX_APP_SECRET,
		DROPBOX_OAUTH_REDIRECT_URI: process.env.DROPBOX_OAUTH_REDIRECT_URI,
		INTEGRATION_TOKEN_KEY: process.env.INTEGRATION_TOKEN_KEY,
		DROPBOX_SYNC_SHARED_FOLDER_ID: process.env.DROPBOX_SYNC_SHARED_FOLDER_ID,
		DROPBOX_SYNC_ALLOWED_ROOT: process.env.DROPBOX_SYNC_ALLOWED_ROOT,
		DROPBOX_SYNC_SHARED_LINK: process.env.DROPBOX_SYNC_SHARED_LINK,
		DROPBOX_SYNC_SHARED_LINK_COHORT_005:
			process.env.DROPBOX_SYNC_SHARED_LINK_COHORT_005,
		COURSE_SYNC_SNAPSHOT_BUCKET: process.env.COURSE_SYNC_SNAPSHOT_BUCKET,
		COURSE_SYNC_STAGE_TOKEN: process.env.COURSE_SYNC_STAGE_TOKEN,
		COURSE_SYNC_WORKER_TOKEN: process.env.COURSE_SYNC_WORKER_TOKEN,
		COURSE_SYNC_OPERATOR_TOKEN: process.env.COURSE_SYNC_OPERATOR_TOKEN,
		VERCEL_TEAM_ID: process.env.VERCEL_TEAM_ID,
		STATS_STRIPE_API_KEY: process.env.STATS_STRIPE_API_KEY,
		GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID,
		GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET,
		DEEPGRAM_API_KEY: process.env.DEEPGRAM_API_KEY,
		UPLOADTHING_URL: process.env.UPLOADTHING_URL,
		POSTMARK_API_KEY: process.env.POSTMARK_API_KEY,
		NEXT_PUBLIC_URL: process.env.NEXT_PUBLIC_URL,
		POSTMARK_WEBHOOK_SECRET: process.env.POSTMARK_WEBHOOK_SECRET,
		NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME:
			process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME,
		NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET:
			process.env.NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET,
		TWITTER_CLIENT_ID: process.env.TWITTER_CLIENT_ID,
		TWITTER_CLIENT_SECRET: process.env.TWITTER_CLIENT_SECRET,
		UPSTASH_REDIS_REST_URL: process.env.UPSTASH_REDIS_REST_URL,
		UPSTASH_REDIS_REST_TOKEN: process.env.UPSTASH_REDIS_REST_TOKEN,
		RESEND_API_KEY: process.env.RESEND_API_KEY,
		AWS_REGION: process.env.AWS_REGION,
		AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID,
		AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY,
		AWS_BUCKET_NAME: process.env.AWS_BUCKET_NAME,
		CONVERTKIT_API_SECRET: process.env.CONVERTKIT_API_SECRET,
		CONVERTKIT_API_KEY: process.env.CONVERTKIT_API_KEY,
		CONVERTKIT_SIGNUP_FORM: process.env.CONVERTKIT_SIGNUP_FORM,
		NEXT_PUBLIC_GOOGLE_ANALYTICS: process.env.NEXT_PUBLIC_GOOGLE_ANALYTICS,
		NEXT_PUBLIC_GOOGLE_ADS_ID: process.env.NEXT_PUBLIC_GOOGLE_ADS_ID,
		EMAIL_SERVER_HOST: process.env.EMAIL_SERVER_HOST,
		EMAIL_SERVER_PORT: process.env.EMAIL_SERVER_PORT,
		POSTMARK_KEY: process.env.POSTMARK_KEY,
		NEXT_PUBLIC_SITE_TITLE: process.env.NEXT_PUBLIC_SITE_TITLE,
		NEXT_PUBLIC_SUPPORT_EMAIL: process.env.NEXT_PUBLIC_SUPPORT_EMAIL,
		SLACK_TOKEN: process.env.SLACK_TOKEN,
		SLACK_SIGNING_SECRET: process.env.SLACK_SIGNING_SECRET,
		SLACK_DEFAULT_CHANNEL_ID: process.env.SLACK_DEFAULT_CHANNEL_ID,
		COURSE_SYNC_SLACK_CHANNEL_ID: process.env.COURSE_SYNC_SLACK_CHANNEL_ID,
		SLACK_CONTENT_BOT_TOKEN: process.env.SLACK_CONTENT_BOT_TOKEN,
		SLACK_CONTENT_BOT_SIGNING_SECRET:
			process.env.SLACK_CONTENT_BOT_SIGNING_SECRET,
		SLACK_CONTENT_CHANNEL_ID: process.env.SLACK_CONTENT_CHANNEL_ID,
		FAL_API_KEY: process.env.FAL_API_KEY,
		FAL_LORA_URL: process.env.FAL_LORA_URL,
		NEXT_PUBLIC_DISCORD_INVITE_URL: process.env.NEXT_PUBLIC_DISCORD_INVITE_URL,
		DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID,
		DISCORD_CLIENT_SECRET: process.env.DISCORD_CLIENT_SECRET,
		DISCORD_BOT_TOKEN: process.env.DISCORD_BOT_TOKEN,
		DISCORD_GUILD_ID: process.env.DISCORD_GUILD_ID,
		DISCORD_MEMBER_ROLE_ID: process.env.DISCORD_MEMBER_ROLE_ID,
		DISCORD_SUBSCRIBER_ROLE_ID: process.env.DISCORD_SUBSCRIBER_ROLE_ID,
		DISCORD_PURCHASER_ROLE_ID: process.env.DISCORD_PURCHASER_ROLE_ID,
		DISCORD_COHORT_001_ROLE_ID: process.env.DISCORD_COHORT_001_ROLE_ID,
		CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY,
		CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET,
		PINECONE_API_KEY: process.env.PINECONE_API_KEY,
		AXIOM_TOKEN: process.env.AXIOM_TOKEN,
		AXIOM_ORG_ID: process.env.AXIOM_ORG_ID,
		MARKETING_RESTRICTED_BATCH_PREFIXES:
			process.env.MARKETING_RESTRICTED_BATCH_PREFIXES,
		DROVR_SHADOW_INGEST_URL: process.env.DROVR_SHADOW_INGEST_URL,
		AIH_EMAIL_VALIDATION_ENABLED: process.env.AIH_EMAIL_VALIDATION_ENABLED,
		DROVR_API_BASE_URL: process.env.DROVR_API_BASE_URL,
		DROVR_API_KEY_ORG_AIHERO: process.env.DROVR_API_KEY_ORG_AIHERO,
		AIH_KIT_SIGNUPS_HISTORY_JSON: process.env.AIH_KIT_SIGNUPS_HISTORY_JSON,
		DROVR_DOI_FORMS: process.env.DROVR_DOI_FORMS,
		AIH_CONFIRM_RECONCILER_OFF_KIT_ENABLED:
			process.env.AIH_CONFIRM_RECONCILER_OFF_KIT_ENABLED,
		AIH_DROVR_CONFIRMATION_METRICS_ENABLED:
			process.env.AIH_DROVR_CONFIRMATION_METRICS_ENABLED,
		DROVR_EXECUTOR_TOKEN: process.env.DROVR_EXECUTOR_TOKEN,
		AI_HERO_VALUE_PATH_TOKEN_SECRET:
			process.env.AI_HERO_VALUE_PATH_TOKEN_SECRET,
		AIHERO_TEST_PRINCIPAL_TOKEN: process.env.AIHERO_TEST_PRINCIPAL_TOKEN,
		AIH_DROVR_OWNER_PERCENT: process.env.AIH_DROVR_OWNER_PERCENT,
		AIH_DROVR_OWNER_EMAILS: process.env.AIH_DROVR_OWNER_EMAILS,
		AIH_DROVR_OWNER_HOLD_EMAILS: process.env.AIH_DROVR_OWNER_HOLD_EMAILS,
		AIH_DROVR_EVERGREEN_ENABLED: process.env.AIH_DROVR_EVERGREEN_ENABLED,
		AIH_DROVR_SURVEY_INTEREST_FACTS_ENABLED:
			process.env.AIH_DROVR_SURVEY_INTEREST_FACTS_ENABLED,
		AIH_KIT_MIRROR_WRITES_ENABLED: process.env.AIH_KIT_MIRROR_WRITES_ENABLED,
		AIH_ENROLMENT_OFF_KIT_ENABLED: process.env.AIH_ENROLMENT_OFF_KIT_ENABLED,
		AIH_GATED_ASKS_OFF_KIT_ENABLED: process.env.AIH_GATED_ASKS_OFF_KIT_ENABLED,
		AIH_WAITLIST_OFF_KIT_ENABLED: process.env.AIH_WAITLIST_OFF_KIT_ENABLED,
		AIH_DROVR_BIRTH_FEED_ENABLED: process.env.AIH_DROVR_BIRTH_FEED_ENABLED,
		AIH_DROVR_SUPPRESSION_PULL_ENABLED:
			process.env.AIH_DROVR_SUPPRESSION_PULL_ENABLED,
		AIH_DROVR_SUPPRESSION_PULL_LIMIT:
			process.env.AIH_DROVR_SUPPRESSION_PULL_LIMIT,
		AIH_DROVR_SUPPRESSION_PULL_SKIP:
			process.env.AIH_DROVR_SUPPRESSION_PULL_SKIP,
		AIH_PURCHASE_ADDRESS_SWEEP: process.env.AIH_PURCHASE_ADDRESS_SWEEP,
		AIH_SUBSCRIBER_COUNT_OWNED_ENABLED:
			process.env.AIH_SUBSCRIBER_COUNT_OWNED_ENABLED,
		AIH_ENTITLEMENT_EVENTS_ENABLED: process.env.AIH_ENTITLEMENT_EVENTS_ENABLED,
		AIH_SHADOW_NEWSLETTER_EXIT_PRODUCER_READY: process.env.AIH_SHADOW_NEWSLETTER_EXIT_PRODUCER_READY,
		AIH_SHADOW_NEWSLETTER_EXIT_RULE_READY: process.env.AIH_SHADOW_NEWSLETTER_EXIT_RULE_READY,
		AIH_SHADOW_NEWSLETTER_EXISTING_EXIT_GATE_ENABLED: process.env.AIH_SHADOW_NEWSLETTER_EXISTING_EXIT_GATE_ENABLED,
		KIT_SHADOW_NEWSLETTER_EXIT_TAG_ID: process.env.KIT_SHADOW_NEWSLETTER_EXIT_TAG_ID,
		KIT_V4_API_KEY: process.env.KIT_V4_API_KEY,
		KIT_WEBHOOK_SECRET: process.env.KIT_WEBHOOK_SECRET,
		LOG_LEVEL: process.env.LOG_LEVEL,
		NEXT_PUBLIC_AXIOM_DATASET: process.env.NEXT_PUBLIC_AXIOM_DATASET,
		GOOG_CREDENTIALS_JSON: process.env.GOOG_CREDENTIALS_JSON,
		GOOG_CALENDAR_IMPERSONATE_USER: process.env.GOOG_CALENDAR_IMPERSONATE_USER,
		ZOOM_ACCOUNT_ID: process.env.ZOOM_ACCOUNT_ID,
		ZOOM_CLIENT_ID: process.env.ZOOM_CLIENT_ID,
		ZOOM_CLIENT_SECRET: process.env.ZOOM_CLIENT_SECRET,
		ZOOM_WEBHOOK_SECRET_TOKEN: process.env.ZOOM_WEBHOOK_SECRET_TOKEN,
		SUPPORT_WEBHOOK_SECRET: process.env.SUPPORT_WEBHOOK_SECRET,
		INBOUND_TRIAGE_HMAC_SECRET: process.env.INBOUND_TRIAGE_HMAC_SECRET,
		FRONT_DESK_API_KEY: process.env.FRONT_DESK_API_KEY,
		FRONT_DESK_URL: process.env.FRONT_DESK_URL,
		FRONT_DESK_PRICING_TOKEN: process.env.FRONT_DESK_PRICING_TOKEN,
		FRONT_DESK_QUOTES_TOKEN: process.env.FRONT_DESK_QUOTES_TOKEN,
		AIH_C5_PRICING_DISABLED: process.env.AIH_C5_PRICING_DISABLED,
		AIH_C5_DECISION_CUTOVER_AT: process.env.AIH_C5_DECISION_CUTOVER_AT,
		INVOICE_LINK_SECRET: process.env.INVOICE_LINK_SECRET,
		INVOICE_LINK_TTL_DAYS: process.env.INVOICE_LINK_TTL_DAYS,
	},
	/**
	 * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation. This is especially
	 * useful for Docker builds.
	 */
	skipValidation: !!process.env.SKIP_ENV_VALIDATION,
	/**
	 * Makes it so that empty strings are treated as undefined. `SOME_VAR: z.string()` and
	 * `SOME_VAR=''` will throw an error.
	 */
	emptyStringAsUndefined: true,
})
