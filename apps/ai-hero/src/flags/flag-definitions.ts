import type { FlagOption } from './flags'
import type { Environment } from './flags-env'

export const COMMERCE_ENABLED = 'commerce-enabled'
export const SHOW_TEAM_PRICING = 'show-team-pricing'
export const C5_PRICING_ENABLED = 'c5-pricing-enabled'
export const SUBSCRIBE_BOT_SHADOW = 'subscribe-bot-shadow'
export const SUBSCRIBE_BOT_ENFORCE = 'subscribe-bot-enforce'
export const PURCHASE_EXIT_PROOF = 'purchase-exit-proof'
export const SIGNUP_SURVEY_INLINE = 'signup-survey-inline'
export const LEARNER_AGENT_NOTICE = 'learner-agent-notice'
export const LEARNER_AGENT_RETIRED = 'learner-agent-retired'

export type FlagConfig = {
	key: string
	name: string
	description: string
	defaultValue: Record<Environment, boolean>
	options: FlagOption<boolean>[]
}

export const FLAGS: Record<
	| typeof COMMERCE_ENABLED
	| typeof SHOW_TEAM_PRICING
	| typeof C5_PRICING_ENABLED
	| typeof SUBSCRIBE_BOT_SHADOW
	| typeof SUBSCRIBE_BOT_ENFORCE
	| typeof PURCHASE_EXIT_PROOF
	| typeof SIGNUP_SURVEY_INLINE
	| typeof LEARNER_AGENT_NOTICE
	| typeof LEARNER_AGENT_RETIRED,
	FlagConfig
> = {
	[LEARNER_AGENT_NOTICE]: {
		key: LEARNER_AGENT_NOTICE,
		name: 'Learner agent retirement notice',
		description:
			'Every learner MCP and /api/learner result carries the retirement notice, and new learner sign-ins (OAuth, device flow, learner tokens) are refused. Existing connections keep working.',
		defaultValue: {
			production: false,
			preview: false,
			development: false,
			test: false,
		},
		options: [
			{ value: false, label: 'Off' },
			{ value: true, label: 'Notice' },
		],
	},
	[LEARNER_AGENT_RETIRED]: {
		key: LEARNER_AGENT_RETIRED,
		name: 'Learner agent retired',
		description:
			'Every learner tool call answers that the connection is retired, with a link to read the lesson on the site. Takes precedence over the notice. Admin and analytics tokens are unaffected.',
		defaultValue: {
			production: false,
			preview: false,
			development: false,
			test: false,
		},
		options: [
			{ value: false, label: 'Live' },
			{ value: true, label: 'Retired' },
		],
	},
	[SUBSCRIBE_BOT_SHADOW]: {
		key: SUBSCRIBE_BOT_SHADOW,
		name: 'Subscribe bot shadow',
		description: 'Observe signup bot decisions without rejecting signups.',
		defaultValue: {
			production: false,
			preview: false,
			development: false,
			test: false,
		},
		options: [
			{ value: false, label: 'Off' },
			{ value: true, label: 'Shadow' },
		],
	},
	[SUBSCRIBE_BOT_ENFORCE]: {
		key: SUBSCRIBE_BOT_ENFORCE,
		name: 'Subscribe bot enforce',
		description: 'Reject suspected signup bots. Takes precedence over shadow.',
		defaultValue: {
			production: false,
			preview: false,
			development: false,
			test: false,
		},
		options: [
			{ value: false, label: 'Off' },
			{ value: true, label: 'Enforce' },
		],
	},
	[PURCHASE_EXIT_PROOF]: {
		key: PURCHASE_EXIT_PROOF,
		name: 'Purchase exit proof',
		description:
			'Accept a recorded Crash Course purchase on a held drovr newsletter handoff as proof the contact left the old sequence. Off, held handoffs wait for the operator exit chain.',
		defaultValue: {
			production: false,
			preview: false,
			development: false,
			test: false,
		},
		options: [
			{ value: false, label: 'Off' },
			{ value: true, label: 'On' },
		],
	},
	[SIGNUP_SURVEY_INLINE]: {
		key: SIGNUP_SURVEY_INLINE,
		name: 'Inline signup survey',
		description:
			'Offers three optional questions after a successful newsletter or list signup.',
		defaultValue: {
			production: false,
			preview: false,
			development: false,
			test: false,
		},
		options: [
			{ value: false, label: 'Off' },
			{ value: true, label: 'On' },
		],
	},
	[COMMERCE_ENABLED]: {
		key: COMMERCE_ENABLED,
		name: 'Commerce Enabled',
		description: 'Controls whether commerce features are enabled.',
		defaultValue: {
			production: false, // Disabled by default in prod
			preview: false, // Disabled in preview for safety
			development: true, // Enabled in dev for local testing
			test: false, // Disabled in test unless explicitly enabled
		},
		options: [
			{ value: false, label: 'Disabled' },
			{ value: true, label: 'Enabled' },
		],
	},
	[SHOW_TEAM_PRICING]: {
		key: SHOW_TEAM_PRICING,
		name: 'Show Team Pricing',
		description: 'Controls visibility of the team pricing widget.',
		defaultValue: {
			production: false, // Hidden by default in prod
			preview: false, // Hidden in preview for safety
			development: true, // Visible in dev for local testing
			test: false, // Hidden in test unless explicitly enabled
		},
		options: [
			{ value: false, label: 'Hidden' },
			{ value: true, label: 'Visible' },
		],
	},
	[C5_PRICING_ENABLED]: {
		key: C5_PRICING_ENABLED,
		name: 'Cohort 5 pricing enabled',
		description:
			'Opens Cohort 5 display, checkout and team invoices. Off, C5 is closed. The AIH_C5_PRICING_DISABLED env override closes C5 whatever this says.',
		defaultValue: {
			production: false, // Closed until an admin opens it
			preview: false, // Closed in preview for safety
			development: true, // Open in dev for local testing
			test: false, // Closed in test unless explicitly enabled
		},
		options: [
			{ value: false, label: 'Closed' },
			{ value: true, label: 'Open' },
		],
	},
} as const

export type FlagKey = keyof typeof FLAGS
