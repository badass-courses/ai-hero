import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server'
import { NextRequest, type NextResponse } from 'next/server'

const authSpy = vi.hoisted(() => vi.fn())

vi.mock('@/server/auth', () => ({
	auth: (middleware: (...args: any[]) => unknown) => {
		return (...args: unknown[]) => {
			authSpy()
			return middleware(...args)
		}
	},
}))

vi.mock('@/server/logger', () => ({
	log: { warn: vi.fn() },
}))

import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

import { FEATURED_PROMO } from '@/components/navigation/promo-config'
import proxy, {
	config,
	hasSessionCookie,
	needsLiveCohortRender,
	SESSION_COOKIE_PREFIXES,
} from './proxy'
import type { OrganizationRole } from './utils/determine-org-access'

const doesProxyMatch = (url: string) =>
	unstable_doesMiddlewareMatch({ config, url })

const runProxy = proxy as unknown as (
	request: NextRequest,
) => Promise<NextResponse>

describe('proxy matcher', () => {
	it.each([
		'/admin',
		'/admin/dashboard',
		'/?code=x',
		'/?coupon=y',
		'/c/ai-coding/real-codebase-risk',
		'/subscribe/logged-in',
		'/products/cohort',
		'/organization-list',
		'/settings/billing',
		'/cohorts/ai-coding',
		'/_cohort-live/ai-coding',
		'/events/ai-hero-live',
		'/invoices',
		'/invoices/charge-123',
		'/team',
		'/profile',
		'/profile/user-123',
		'/thanks/purchase',
		'/transfer/purchase-123',
		'/welcome',
		'/rss.xml',
		'/skills/rss.xml',
		'/sitemap.md',
		'/llms.txt',
		'/md/skills',
		'/md/workshops/agentic-coding/lesson-one',
		'/skills.md',
		'/workshops/agentic-coding/lesson-one.md',
		'/skills%E2%80%94discussed',
		'/grill-with-doc%EE%80%80s',
		'/archived%ZZ',
		'/archived%E2%80',
	])('includes %s', (url) => {
		expect(doesProxyMatch(url)).toBe(true)
	})

	it.each([
		'/',
		'/a-public-post',
		'/lists',
		'/lists/ai-coding',
		'/sitemap.xml',
		'/ai-coding-dictionary',
		'/ai-coding-dictionary/agent',
		'/q',
		'/courses',
		'/workshops',
		'/workshops/agentic-coding/lesson-one',
		'/api/trpc/cohorts.get',
		'/api/auth/callback/github?code=oauth-fixture&state=fixture',
		'/api/auth/callback/discord?code=oauth-fixture',
		'/api/auth/callback/email?code=email-fixture&token=fixture',
		'/robots.txt?code=ordinary',
		'/_next/static/chunks/app.js',
		'/favicon.ico',
		'/robots.txt',
	])('excludes %s', (url) => {
		expect(doesProxyMatch(url)).toBe(false)
	})
})

describe('private cohort entry', () => {
	it('exchanges only the C5 shortlink after the featured promo changes', async () => {
		vi.stubEnv('AIH_COUPON_BATCH_ENABLED', 'true')
		const originalHref = FEATURED_PROMO.navHref
		FEATURED_PROMO.navHref = '/cohorts/next-promo'
		try {
			const code = `c5comp_${'a'.repeat(40)}`
			const next = await runProxy(new NextRequest(`https://example.test/c/next-promo?code=${code}`))
			expect(next.headers.get('x-middleware-next')).toBe('1')
			expect(next.headers.getSetCookie()).toEqual([])
			const c5 = await runProxy(new NextRequest(`https://example.test/c/software-factories-for-real-engineers-xdy1m?code=${code}`))
			expect(c5.status).toBe(303)
			expect(c5.headers.get('location')).toBe('https://example.test/cohorts/software-factories-for-real-engineers-xdy1m')
			expect(c5.cookies.get('aih-c5-comp')?.path).toBe('/cohorts/software-factories-for-real-engineers-xdy1m')
		} finally {
			FEATURED_PROMO.navHref = originalHref
			vi.unstubAllEnvs()
		}
	})

	it.each([
		['true', '/c/ordinary-shortlink'],
		['', '/c/ordinary-shortlink'],
		['', '/c/software-factories-for-real-engineers-xdy1m'],
	])('keeps unrelated or disabled short entries untouched (flag=%s)', async (flag, path) => {
		vi.stubEnv('AIH_COUPON_BATCH_ENABLED', flag)
		if (!flag) delete process.env.AIH_COUPON_BATCH_ENABLED
		try {
			const code = `c5comp_${'a'.repeat(40)}`
			const response = await runProxy(new NextRequest(`https://example.test${path}?code=${code}`))
			expect(response.headers.get('x-middleware-next')).toBe('1')
			expect(response.headers.get('location')).toBeNull()
			expect(response.headers.getSetCookie()).toEqual([])
		} finally {
			vi.unstubAllEnvs()
		}
	})

	it.each([
		['/c/ai-coding/real-codebase-risk', '/cohorts/ai-coding-for-real-engineers-m0k0w'],
		['/c/unknown-campaign/unknown-variant', '/cohorts/ai-coding-for-real-engineers-m0k0w'],
		['/cohorts/SYNTHETIC-C5', '/cohorts/synthetic-c5'],
		['/c/SOFTWARE-FACTORIES-FOR-REAL-ENGINEERS-XDY1M', '/cohorts/software-factories-for-real-engineers-xdy1m'],
	])('exchanges a bearer on %s for narrowly scoped cookies', async (entry, target) => {
		vi.stubEnv('AIH_COUPON_BATCH_ENABLED', 'true')
		try {
			const code = `c5comp_${'a'.repeat(40)}`
			const response = await runProxy(new NextRequest(`https://example.test${entry}?code=${code}&utm_source=fixture`))
			expect(response.status).toBe(303)
			expect(response.headers.get('location')).toBe(`https://example.test${target}?utm_source=fixture`)
			expect(response.headers.get('cache-control')).toBe('private, no-store')
			expect(response.cookies.get('aih-c5-comp')).toMatchObject({
				value: `${target}~${code}`, path: target, httpOnly: true,
			})
			expect(response.cookies.get('aih-c5-comp-redeem')).toMatchObject({
				value: `${target}~${code}`, path: '/api/coursebuilder/redeem/coupon',
			})
		} finally {
			vi.unstubAllEnvs()
		}
	})
})

describe('encoded post URLs', () => {
	it.each(['/archived%ZZ', '/archived%E2%80'])('returns 400 for %s', async (path) => {
		const response = await runProxy(new NextRequest(`https://example.test${path}`))

		expect(response.status).toBe(400)
		expect(response.body).toBeNull()
	})

	it('passes through a valid encoded post without checking the session', async () => {
		authSpy.mockClear()
		const response = await runProxy(new NextRequest('https://example.test/skills%E2%80%94discussed', {
			headers: { cookie: 'authjs.session-token=synthetic' },
		}))

		expect(response.headers.get('x-middleware-next')).toBe('1')
		expect(authSpy).not.toHaveBeenCalled()
	})
})

describe('roleless organization routing', () => {
	const rolelessRequest = (path: string) =>
		Object.assign(
			new NextRequest(`https://www.aihero.dev${path}`, {
				headers: { cookie: 'authjs.session-token=abc' },
			}),
			{
				auth: { user: { id: 'buyer', roles: [], organizationRoles: [] } },
			},
		)

	it('lets a roleless buyer load the organization list instead of redirecting to itself', async () => {
		const response = await runProxy(
			rolelessRequest('/organization-list#my-courses'),
		)

		expect(response.headers.get('x-middleware-next')).toBe('1')
		expect(response.headers.get('location')).toBeNull()
	})

	it.each(['/invoices/mc_synthetic'])(
		'leaves single invoice authorization to the page for %s',
		async (path) => {
			const response = await runProxy(rolelessRequest(path))
			expect(response.headers.get('x-middleware-next')).toBe('1')
			expect(response.headers.get('location')).toBeNull()
		},
	)

	it('returns 404 for a malformed escape in an invoice path', async () => {
		const response = await runProxy(rolelessRequest('/invoices/%E0%A4%A'))
		expect(response.status).toBe(404)
		expect(response.headers.get('location')).toBeNull()
		expect(response.headers.get('referrer-policy')).toBe('no-referrer')
		expect(response.headers.get('cache-control')).toBe('private, no-store')
	})
	it('removes an invalid query token before organization routing or rendering', async () => {
		const response = await runProxy(
			rolelessRequest('/invoices/mc_synthetic?t=garbage'),
		)
		expect(response.status).toBe(307)
		expect(response.headers.get('location')).toBe(
			'https://www.aihero.dev/invoices/mc_synthetic',
		)
		expect(response.headers.get('referrer-policy')).toBe('no-referrer')
		expect(response.headers.get('cache-control')).toBe('private, no-store')
	})

	it('still sends a roleless buyer from the team page to the organization list', async () => {
		const response = await runProxy(rolelessRequest('/team'))

		expect(response.status).toBe(307)
		expect(response.headers.get('location')).toBe(
			'https://www.aihero.dev/organization-list',
		)
	})
})

describe('static route handler OPTIONS', () => {
	it.each(['/skills.md', '/md/skills', '/rss.xml', '/sitemap.md'])(
		'answers OPTIONS %s at the edge with 200 instead of a 204',
		async (path) => {
			const response = await runProxy(
				new NextRequest(`https://www.aihero.dev${path}?_rsc=abc`, {
					method: 'OPTIONS',
				}),
			)

			expect(response.status).toBe(200)
			expect(response.headers.get('allow')).toBe('GET, HEAD, OPTIONS')
			expect(response.headers.get('x-middleware-next')).toBeNull()
		},
	)

	it('passes GET through untouched', async () => {
		const response = await runProxy(
			new NextRequest('https://www.aihero.dev/skills.md'),
		)

		expect(response.headers.get('x-middleware-next')).toBe('1')
		expect(response.headers.get('x-middleware-rewrite')).toBeNull()
	})

	it('does not intercept OPTIONS on other paths', async () => {
		const response = await runProxy(
			new NextRequest('https://www.aihero.dev/admin', { method: 'OPTIONS' }),
		)

		expect(response.headers.get('allow')).toBeNull()
		expect(response.headers.get('x-middleware-rewrite')).toContain('/not-found')
	})
})

describe('admin entry', () => {
	const learnerOrg = {
		name: 'learner',
		active: true,
		organizationId: 'org-fixture',
	}
	const billingOrg = {
		name: 'billing_admin',
		active: true,
		organizationId: 'org-fixture',
	}

	function request(
		path: string,
		roles: string[] | null,
		organizationRoles: OrganizationRole[] = [],
		currentOrgId?: string,
	) {
		const request = new NextRequest(`https://example.test${path}`)
		if (roles !== null) request.cookies.set('authjs.session-token', 'session-fixture')
		if (currentOrgId) request.cookies.set('organizationId', currentOrgId)
		return Object.assign(request, {
			auth: roles && {
				user: { roles: roles.map((name) => ({ name })), organizationRoles },
			},
		})
	}

	it.each([
		{ roles: ['admin'], path: '/admin/dashboard', orgs: [] },
		{
			roles: ['admin', 'analytics_viewer', 'reviewer'],
			path: '/admin/dashboard',
			orgs: [],
		},
		{
			roles: ['analytics_viewer'],
			path: '/admin/analytics',
			orgs: [learnerOrg],
		},
		{
			roles: ['analytics_viewer', 'reviewer'],
			path: '/admin/analytics',
			orgs: [learnerOrg],
		},
	])('redirects $roles only to $path', async ({ roles, path, orgs }) => {
		const response = await runProxy(request('/admin', roles, orgs))
		expect(response.status).toBe(307)
		expect(response.headers.get('location')).toBe(`https://example.test${path}`)
		expect(response.headers.get('cache-control')).toBe('private, no-store')
		expect(await response.text()).toBe('')
	})

	it.each([
		{ roles: null, orgs: [] },
		{ roles: [], orgs: [learnerOrg] },
		{ roles: [], orgs: [{ ...billingOrg, name: 'admin' }] },
		{ roles: ['contributor'], orgs: [learnerOrg] },
		{ roles: ['reviewer'], orgs: [learnerOrg] },
		{ roles: ['analytics_viewer'], orgs: [] },
		{
			roles: ['analytics_viewer', 'reviewer'],
			orgs: [{ ...billingOrg, active: false }],
		},
	])('keeps the refusal for $roles with $orgs', async ({ roles, orgs }) => {
		const response = await runProxy(request('/admin', roles, orgs, 'stale-org'))
		expect(response.headers.get('x-middleware-rewrite')).toBe(
			'https://example.test/not-found',
		)
		expect(response.headers.get('x-middleware-next')).toBeNull()
		expect(response.headers.get('cache-control')).toBe('private, no-store')
		expect(await response.text()).toBe('')
	})

	it.each([
		['missing', undefined],
		['stale', 'stale-org'],
	] as const)(
		'lets a viewer select an org with a %s cookie',
		async (_, cookie) => {
			for (const name of ['billing_admin', 'member', 'admin']) {
				const roles = ['analytics_viewer', 'reviewer']
				const org: OrganizationRole = { ...billingOrg, name }
				const orgs = [org]
				const entry = await runProxy(request('/admin', roles, orgs, cookie))
				expect(entry.status).toBe(307)
				expect(entry.headers.get('location')).toBe(
					'https://example.test/organization-list',
				)
				expect(entry.headers.get('cache-control')).toBe('private, no-store')
				expect(entry.cookies.get('organizationId')).toBeUndefined()
				authSpy.mockClear()
				const picker = await runProxy(
					request('/organization-list', roles, orgs, cookie),
				)
				expect(authSpy).toHaveBeenCalledTimes(1)
				expect(picker.headers.get('location')).toBeNull()
				expect(picker.headers.get('x-middleware-next')).toBe('1')

				// After the existing picker sets the selected org, revisit /admin.
				const selected = org.organizationId
				const next = await runProxy(request('/admin', roles, orgs, selected))
				expect(next.headers.get('location')).toBe(
					'https://example.test/admin/analytics',
				)
				expect(next.headers.get('cache-control')).toBe('private, no-store')
				const analytics = await runProxy(
					request('/admin/analytics', roles, orgs, selected),
				)
				expect(analytics.headers.get('x-middleware-next')).toBe('1')
				expect(analytics.headers.get('x-organization-id')).toBe(selected)
			}
		},
	)

	it('keeps the Analytics subtree and org gates unchanged', async () => {
		const mixedRoles = ['analytics_viewer', 'reviewer']
		const analytics = await runProxy(
			request('/admin/analytics/surveys', mixedRoles, [learnerOrg]),
		)
		expect(analytics.headers.get('x-middleware-next')).toBe('1')
		const organizationSelection = await runProxy(
			request('/admin/analytics', mixedRoles),
		)
		expect(organizationSelection.headers.get('location')).toBe(
			'https://example.test/organization-list',
		)
		for (const [path, roles] of [
			['/admin/pages', mixedRoles],
			['/admin/analytics-other', mixedRoles],
			['/admin/analytics', ['reviewer']],
			['/admin/analytics', null],
		] as const) {
			const refused = await runProxy(
				request(path, roles && [...roles], [learnerOrg]),
			)
			expect(refused.headers.get('x-middleware-rewrite')).toBe(
				'https://example.test/not-found',
			)
		}
	})
})

describe('homepage coupon rewrite', () => {
	it.each([
		['code', 'golden-code'],
		['coupon', 'golden-coupon'],
	])('rewrites %s and preserves the full query', async (key, value) => {
		const response = await runProxy(
			new NextRequest(
				`https://www.aihero.dev/?${key}=${value}&utm_source=share`,
				{
					headers: {
						host: 'localhost:3000',
						'x-forwarded-proto': 'http',
					},
				},
			),
		)

		expect(response.headers.get('x-middleware-rewrite')).toBe(
			`http://localhost:3000/home-coupon?${key}=${value}&utm_source=share`,
		)
	})
})

describe('session lookup avoidance', () => {
	beforeEach(() => authSpy.mockClear())

	it.each([
		'/rss.xml',
		'/llms.txt',
		'/sitemap.md',
		'/skills.md',
		'/c/ai-coding/real-codebase-risk',
	])('answers %s without invoking auth()', async (path) => {
		const req = new NextRequest(`https://www.aihero.dev${path}`, {
			headers: { cookie: 'authjs.session-token=abc' },
		})
		await runProxy(req)
		expect(authSpy).not.toHaveBeenCalled()
	})

	it('skips auth() on /cohorts without a session cookie', async () => {
		const res = await runProxy(
			new NextRequest('https://www.aihero.dev/cohorts/ai-coding'),
		)
		expect(res.status).toBe(200)
		expect(authSpy).not.toHaveBeenCalled()
	})

	it.each(['authjs.session-token', '__Secure-authjs.session-token.0'])(
		'still invokes auth() on /cohorts with %s',
		async (name) => {
			await runProxy(
				new NextRequest('https://www.aihero.dev/cohorts/ai-coding', {
					headers: { cookie: `${name}=abc` },
				}),
			)
			expect(authSpy).toHaveBeenCalledTimes(1)
		},
	)

	it.each(['/admin/dashboard', '/invoices/charge-123'])(
		'always invokes auth() on %s',
		async (path) => {
			await runProxy(new NextRequest(`https://www.aihero.dev${path}`))
			expect(authSpy).toHaveBeenCalledTimes(1)
		},
	)
})

// Pinned from the lockfile: next 16.2.7, next-auth 5.0.0-beta.25,
// @auth/core 0.37.2 (cookie 0.7.1 parser). Re-check these on upgrade.
// `@auth/core` does not export its cookie internals, so load the pinned file
// next to its public entry point.
const loadAuthCookieParser = () => {
	const coreRequire = createRequire(
		createRequire(import.meta.url).resolve('@auth/core'),
	)
	return coreRequire('cookie').parse as (header: string) => Record<string, string>
}

const loadSessionStore = async () => {
	const entry = createRequire(import.meta.url).resolve('@auth/core')
	const mod = await import(
		pathToFileURL(path.join(path.dirname(entry), 'lib/utils/cookie.js')).href
	)
	return mod.SessionStore as new (
		option: unknown,
		cookies: Record<string, string>,
		logger: unknown,
	) => { value: string }
}

describe('hasSessionCookie matches Auth.js SessionStore', () => {
	const names = SESSION_COOKIE_PREFIXES.flatMap((prefix) => [
		prefix,
		`${prefix}.0`,
		`${prefix}.12`,
		`${prefix}.extra`,
		`${prefix}-old`,
		`${prefix}x`,
	])
	const logger = { debug() {}, error() {}, warn() {} }

	it.each(SESSION_COOKIE_PREFIXES)(
		'treats every cookie SessionStore reads for %s as a session',
		async (prefix) => {
			const SessionStore = await loadSessionStore()
			for (const name of names.filter((n) => n.startsWith(prefix))) {
				const store = new SessionStore(
					{ name: prefix, options: {} },
					{ [name]: 'abc' },
					logger,
				)
				expect(store.value).toBe('abc')
				const req = new NextRequest('https://www.aihero.dev/cohorts/x', {
					headers: { cookie: `${name}=abc` },
				})
				expect(hasSessionCookie(req)).toBe(true)
			}
		},
	)

	it.each(SESSION_COOKIE_PREFIXES)(
		'routes duplicate %s headers to auth whenever SessionStore sees a value',
		async (prefix) => {
			const SessionStore = await loadSessionStore()
			const parse = loadAuthCookieParser()
			const logger = { debug() {}, error() {}, warn() {} }
			for (const header of [
				`${prefix}=FAKE; ${prefix}=`,
				`${prefix}=; ${prefix}=FAKE`,
				`${prefix}=FAKE; ${prefix}=FAKE2`,
				`${prefix}=`,
			]) {
				const store = new SessionStore(
					{ name: prefix, options: {} },
					parse(header),
					logger,
				)
				const req = new NextRequest('https://www.aihero.dev/cohorts/x', {
					headers: { cookie: header },
				})
				// Name match only, whatever the value, so this holds even when
				// Next's RequestCookies and Auth.js disagree on which value wins.
				expect(hasSessionCookie(req)).toBe(true)
				if (store.value) expect(hasSessionCookie(req)).toBe(true)
			}
		},
	)

	it('is false for unrelated cookies', () => {
		const req = new NextRequest('https://www.aihero.dev/cohorts/x', {
			headers: { cookie: 'organizationId=1; authjs.csrf-token=x' },
		})
		expect(hasSessionCookie(req)).toBe(false)
	})
})

describe('cohort static ISR vs live rewrite', () => {
	const C5 = '/cohorts/software-factories-for-real-engineers-xdy1m'

	beforeEach(() => authSpy.mockClear())

	it.each([
		C5,
		`${C5}?utm_source=twitter&utm_medium=social&gclid=abc123`,
		'/cohorts/ai-coding-for-real-engineers-m0k0w',
	])('serves signed-out %s from the static ISR route without rewrite or auth()', async (path) => {
		const res = await runProxy(new NextRequest(`https://www.aihero.dev${path}`))
		expect(res.headers.get('x-middleware-next')).toBe('1')
		expect(res.headers.get('x-middleware-rewrite')).toBeNull()
		expect(authSpy).not.toHaveBeenCalled()
	})

	it.each([
		['via', 'alice-gift'],
		['allowPurchase', 'true'],
		['code', 'special-code'],
		['coupon', 'coupon_h8hfc'],
		['claim', 'evergreen-1'],
	])('rewrites signed-out cohort page with ?%s=%s to /_cohort-live and preserves query', async (key, value) => {
		const res = await runProxy(
			new NextRequest(
				`https://www.aihero.dev${C5}?${key}=${value}&utm_source=email`,
			),
		)
		expect(res.headers.get('x-middleware-rewrite')).toBe(
			`https://www.aihero.dev/_cohort-live/software-factories-for-real-engineers-xdy1m?${key}=${value}&utm_source=email`,
		)
		expect(authSpy).not.toHaveBeenCalled()
	})

	it('rewrites signed-out cohort page with gift or early-bird cookie to /_cohort-live', async () => {
		for (const cookie of ['c5_gift=sealed.sig', 'c5_early_bird_code=coupon_h8hfc']) {
			const res = await runProxy(
				new NextRequest(`https://www.aihero.dev${C5}`, {
					headers: { cookie },
				}),
			)
			expect(res.headers.get('x-middleware-rewrite')).toBe(
				'https://www.aihero.dev/_cohort-live/software-factories-for-real-engineers-xdy1m',
			)
		}
	})

	it('rewrites signed-out cohort page with matching private comp cookie and preserves private headers', async () => {
		const code = `c5comp_${'a'.repeat(40)}`
		const res = await runProxy(
			new NextRequest(`https://www.aihero.dev${C5}`, {
				headers: { cookie: `aih-c5-comp=${C5}~${code}` },
			}),
		)
		expect(res.headers.get('x-middleware-rewrite')).toBe(
			'https://www.aihero.dev/_cohort-live/software-factories-for-real-engineers-xdy1m',
		)
		expect(res.headers.get('cache-control')).toBe('private, no-store')
		expect(res.headers.get('referrer-policy')).toBe('no-referrer')
	})

	it('rewrites authenticated users on /cohorts/[slug] to /_cohort-live and preserves org headers', async () => {
		const req = Object.assign(
			new NextRequest(`https://www.aihero.dev${C5}`, {
				headers: { cookie: 'authjs.session-token=valid; organizationId=org-1' },
			}),
			{
				auth: {
					user: {
						id: 'buyer-1',
						roles: [],
						organizationRoles: [
							{ name: 'learner', active: true, organizationId: 'org-1' },
						],
					},
				},
			},
		)
		const res = await runProxy(req)
		expect(res.headers.get('x-middleware-rewrite')).toBe(
			'https://www.aihero.dev/_cohort-live/software-factories-for-real-engineers-xdy1m',
		)
		expect(res.headers.get('x-organization-id')).toBe('org-1')
	})

	it('serves static ISR when a stale session cookie resolves to no user', async () => {
		const req = Object.assign(
			new NextRequest(`https://www.aihero.dev${C5}`, {
				headers: { cookie: 'authjs.session-token=expired' },
			}),
			{ auth: null },
		)
		const res = await runProxy(req)
		expect(res.headers.get('x-middleware-next')).toBe('1')
		expect(res.headers.get('x-middleware-rewrite')).toBeNull()
	})

	it.each([
		'/cohorts/new',
		`${C5}/for-teams`,
		`${C5}/edit`,
		`${C5}.md`,
		'/cohorts/cohort-005-xdy1m',
		'/cohorts/software-factories-for-real-engineers',
		'/cohorts/build-your-own-ai-personal-assistant-in-type-script',
	])('never rewrites %s to /_cohort-live', async (path) => {
		const req = Object.assign(
			new NextRequest(`https://www.aihero.dev${path}?via=alice`, {
				headers: { cookie: 'authjs.session-token=valid; organizationId=org-1' },
			}),
			{
				auth: {
					user: {
						id: 'buyer-1',
						roles: [],
						organizationRoles: [
							{ name: 'learner', active: true, organizationId: 'org-1' },
						],
					},
				},
			},
		)
		const res = await runProxy(req)
		expect(res.headers.get('x-middleware-rewrite')).toBeNull()
	})

	it('never rewrites negotiated markdown requests on /cohorts/[slug]', async () => {
		const res = await runProxy(
			new NextRequest(`https://www.aihero.dev${C5}?via=alice`, {
				headers: { accept: 'text/markdown' },
			}),
		)
		expect(res.headers.get('x-middleware-next')).toBe('1')
		expect(res.headers.get('x-middleware-rewrite')).toBeNull()
	})

	it('permanently redirects direct /_cohort-live/[slug] requests to /cohorts/[slug] with 308 and preserves query', async () => {
		const res = await runProxy(
			new NextRequest(
				'https://www.aihero.dev/_cohort-live/software-factories-for-real-engineers-xdy1m?via=alice&utm_source=share',
				{
					headers: { cookie: 'authjs.session-token=valid' },
				},
			),
		)
		expect(res.status).toBe(308)
		expect(res.headers.get('location')).toBe(
			'https://www.aihero.dev/cohorts/software-factories-for-real-engineers-xdy1m?via=alice&utm_source=share',
		)
		expect(res.headers.get('x-middleware-rewrite')).toBeNull()
		expect(authSpy).not.toHaveBeenCalled()
	})

	it('keeps the internal rewrite origin equal to req.nextUrl.origin when Host and x-forwarded-proto differ', async () => {
		const req = new NextRequest(
			`http://localhost:3310${C5}?code=ordinary-free`,
			{
				headers: {
					host: '127.0.0.1:3310',
					'x-forwarded-proto': 'https',
				},
			},
		)
		const res = await runProxy(req)
		expect(res.headers.get('x-middleware-rewrite')).toBe(
			`${req.nextUrl.origin}/_cohort-live/software-factories-for-real-engineers-xdy1m?code=ordinary-free`,
		)
	})

	it('still 308 redirects direct /_cohort-live/[slug] requests carrying a forged internal header', async () => {
		const res = await runProxy(
			new NextRequest(
				'http://127.0.0.1:3310/_cohort-live/software-factories-for-real-engineers-xdy1m?code=ordinary-free',
				{
					headers: {
						host: '127.0.0.1:3310',
						'x-cohort-live-internal': 'forged-token',
					},
				},
			),
		)
		expect(res.status).toBe(308)
		expect(res.headers.get('location')).toBe(
			'http://127.0.0.1:3310/cohorts/software-factories-for-real-engineers-xdy1m?code=ordinary-free',
		)
	})

	it('lets Next loopback proxy re-entry pass through with the per-process internal token and strips it', async () => {
		const pass1 = await runProxy(
			new NextRequest(`http://127.0.0.1:3310${C5}?code=ordinary-free`, {
				headers: { host: '127.0.0.1:3310' },
			}),
		)
		const token = pass1.headers.get(
			'x-middleware-request-x-cohort-live-internal',
		)
		expect(token).toBeTruthy()

		const pass2 = await runProxy(
			new NextRequest(
				'http://localhost:3310/_cohort-live/software-factories-for-real-engineers-xdy1m?code=ordinary-free',
				{
					headers: {
						host: 'localhost:3310',
						'x-cohort-live-internal': token!,
					},
				},
			),
		)
		expect(pass2.status).toBe(200)
		expect(pass2.headers.get('x-middleware-next')).toBe('1')
		expect(pass2.headers.get('location')).toBeNull()
		expect(
			pass2.headers.get('x-middleware-request-x-cohort-live-internal'),
		).toBeNull()
		expect(pass2.headers.get('referrer-policy')).toBeNull()

		const code = `c5comp_${'a'.repeat(40)}`
		const pass2Comp = await runProxy(
			new NextRequest(
				'http://localhost:3310/_cohort-live/software-factories-for-real-engineers-xdy1m',
				{
					headers: {
						host: 'localhost:3310',
						cookie: `aih-c5-comp=${C5}~${code}`,
						'x-cohort-live-internal': token!,
					},
				},
			),
		)
		expect(pass2Comp.status).toBe(200)
		expect(pass2Comp.headers.get('x-middleware-next')).toBe('1')
		expect(pass2Comp.headers.get('cache-control')).toBe('private, no-store')
		expect(pass2Comp.headers.get('referrer-policy')).toBe('no-referrer')
	})

	it('serves static ISR for signed-out visitors when x-vercel-ip-country is US or missing', async () => {
		const prevDefault = process.env.DEFAULT_COUNTRY
		delete process.env.DEFAULT_COUNTRY
		try {
			for (const headers of [
				{} as Record<string, string>,
				{ 'x-vercel-ip-country': 'US' },
				{ 'x-vercel-ip-country': 'us' },
			]) {
				const req = new NextRequest(`https://www.aihero.dev${C5}`, { headers })
				expect(needsLiveCohortRender(req)).toBe(false)
				const res = await runProxy(req)
				expect(res.headers.get('x-middleware-next')).toBe('1')
				expect(res.headers.get('x-middleware-rewrite')).toBeNull()
				expect(authSpy).not.toHaveBeenCalled()
			}
		} finally {
			if (prevDefault !== undefined) process.env.DEFAULT_COUNTRY = prevDefault
		}
	})

	it.each([
		['IN', 'PPP country India'],
		['BR', 'PPP country Brazil'],
		['GB', 'non-default non-PPP country UK'],
		['DE', 'non-default non-PPP country Germany'],
	])(
		'rewrites signed-out visitors from %s (%s) to /_cohort-live without calling auth()',
		async (country) => {
			const prevDefault = process.env.DEFAULT_COUNTRY
			delete process.env.DEFAULT_COUNTRY
			try {
				const req = new NextRequest(`https://www.aihero.dev${C5}`, {
					headers: { 'x-vercel-ip-country': country },
				})
				expect(needsLiveCohortRender(req)).toBe(true)
				const res = await runProxy(req)
				expect(res.headers.get('x-middleware-rewrite')).toBe(
					'https://www.aihero.dev/_cohort-live/software-factories-for-real-engineers-xdy1m',
				)
				expect(authSpy).not.toHaveBeenCalled()
			} finally {
				if (prevDefault !== undefined) process.env.DEFAULT_COUNTRY = prevDefault
			}
		},
	)
})
