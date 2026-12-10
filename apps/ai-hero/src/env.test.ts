import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
	vi.unstubAllEnvs()
	vi.resetModules()
})

function stubRequiredEnv() {
	vi.stubEnv('SKIP_ENV_VALIDATION', '')
	for (const name of [
		'STRIPE_SECRET_TOKEN',
		'STRIPE_WEBHOOK_SECRET',
		'COURSEBUILDER_URL',
		'NEXTAUTH_URL',
		'OPENAI_API_KEY',
		'INNGEST_EVENT_KEY',
		'INNGEST_SIGNING_KEY',
		'MUX_SECRET_KEY',
		'MUX_ACCESS_TOKEN_ID',
		'OPENAI_MODEL_ID',
		'UPSTASH_REDIS_REST_TOKEN',
		'DEEPGRAM_API_KEY',
		'UPLOADTHING_URL',
		'POSTMARK_API_KEY',
		'POSTMARK_WEBHOOK_SECRET',
		'CONVERTKIT_API_SECRET',
		'CONVERTKIT_API_KEY',
		'CLOUDINARY_API_KEY',
		'CLOUDINARY_API_SECRET',
		'NEXT_PUBLIC_APP_NAME',
		'NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME',
		'NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET',
		'NEXT_PUBLIC_SUPPORT_EMAIL',
		'NEXT_PUBLIC_SITE_TITLE',
	])
		vi.stubEnv(name, 'test-value')
	vi.stubEnv('DATABASE_URL', 'https://database.example.test')
	vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.example.test')
	vi.stubEnv('NEXT_PUBLIC_URL', 'https://aihero.example.test')
	vi.stubEnv('CONVERTKIT_SIGNUP_FORM', '123456')
}

it('loads the app with a malformed Cohort 005 link; link validation belongs to its poll', async () => {
	stubRequiredEnv()
	vi.stubEnv('DROPBOX_SYNC_SHARED_LINK', 'https://www.dropbox.com/crash')
	vi.stubEnv('DROPBOX_SYNC_SHARED_LINK_COHORT_005', 'not-a-url')
	vi.doUnmock('@/env.mjs')
	vi.resetModules()
	const { env } = await import('./env.mjs')
	expect(env.DROPBOX_SYNC_SHARED_LINK_COHORT_005).toBe('not-a-url')
	expect(env.DROPBOX_SYNC_SHARED_LINK).toBe('https://www.dropbox.com/crash')
})

it('exposes the configured value-path signing secret to server routes', async () => {
	const secret = 'test-value-path-secret-at-least-16-chars'
	vi.stubEnv('SKIP_ENV_VALIDATION', '1')
	vi.stubEnv('AI_HERO_VALUE_PATH_TOKEN_SECRET', secret)
	// The shared Vitest setup mocks @/env.mjs; exercise the real t3 createEnv map.
	vi.doUnmock('@/env.mjs')
	vi.resetModules()

	const { env } = await import('./env.mjs')
	expect(env.AI_HERO_VALUE_PATH_TOKEN_SECRET).toBe(secret)
})

it.each([
	[
		'preview',
		'deployment.example.test',
		'https://deployment.example.test',
		'https://deployment.example.test',
	],
	[
		'production',
		'deployment.example.test',
		'https://deployment.example.test',
		'https://project.example.test',
	],
	[
		'production',
		undefined,
		'https://auth.example.test',
		'https://course.example.test',
	],
	[
		undefined,
		undefined,
		'https://auth.example.test',
		'https://course.example.test',
	],
])(
	'resolves validated origins (%s, VERCEL_URL=%s)',
	async (deployment, deploymentHost, authUrl, courseUrl) => {
		stubRequiredEnv()
		vi.stubEnv('VERCEL_ENV', deployment ?? '')
		vi.stubEnv('VERCEL_URL', deploymentHost ?? '')
		vi.stubEnv(
			'VERCEL_PROJECT_PRODUCTION_URL',
			deploymentHost ? 'project.example.test' : '',
		)
		if (!deployment) delete process.env.VERCEL_ENV
		if (!deploymentHost) {
			delete process.env.VERCEL_URL
			delete process.env.VERCEL_PROJECT_PRODUCTION_URL
		}
		vi.stubEnv('NEXT_PUBLIC_URL', 'https://site.example.test')
		vi.stubEnv('COURSEBUILDER_URL', 'https://course.example.test')
		vi.stubEnv('NEXTAUTH_URL', 'https://auth.example.test')
		vi.doUnmock('@/env.mjs')
		vi.resetModules()
		const { env } = await import('./env.mjs')
		expect(env.NEXTAUTH_URL).toBe(authUrl)
		expect(env.COURSEBUILDER_URL).toBe(courseUrl)
		expect(env.NEXT_PUBLIC_URL).toBe('https://site.example.test')
	},
)

it.each(['preview', 'production', undefined])(
	'resolves origins with validation skipped (%s)',
	async (deployment) => {
		vi.stubEnv('SKIP_ENV_VALIDATION', '1')
		vi.stubEnv('VERCEL_ENV', deployment ?? '')
		if (deployment === undefined) delete process.env.VERCEL_ENV
		vi.stubEnv('VERCEL_URL', 'deployment.example.test')
		vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'project.example.test')
		vi.stubEnv('NEXT_PUBLIC_URL', 'https://site.example.test')
		vi.stubEnv('COURSEBUILDER_URL', 'https://course.example.test')
		vi.stubEnv('NEXTAUTH_URL', 'https://auth.example.test')
		vi.doUnmock('@/env.mjs')
		vi.resetModules()
		const { env } = await import('./env.mjs')
		const preview =
			deployment === 'preview' ? 'https://deployment.example.test' : undefined
		expect(env.NEXT_PUBLIC_URL).toBe('https://site.example.test')
		expect(env.COURSEBUILDER_URL).toBe(preview ?? 'https://course.example.test')
		expect(env.NEXTAUTH_URL).toBe(preview ?? 'https://auth.example.test')
	},
)
