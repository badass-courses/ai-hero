import { describe, expect, it } from 'vitest'

import { TIDY_ADDRESS_BOOTSTRAP } from './tidy-address'

const O = 'https://www.example.test'

/** A tab opened at `path`, as far as the head script can see it. */
function open(
	path: string,
	{ referrer = '', storage = true, stored = new Map<string, string>() } = {},
) {
	const location = new URL(path, O)
	const listeners = new Map<string, () => void>()
	const go = (_state: unknown, _title: string, to: string) => {
		location.href = new URL(to, location.href).href
	}
	const history = { state: null, pushState: go, replaceState: go }
	const window: {
		aihReaderId?: string
		aihAddressTidied?: boolean
		dataLayer: unknown[]
	} = {
		dataLayer: [],
	}
	const page = {
		window,
		location,
		history,
		document: { referrer },
		addEventListener: (type: string, listener: () => void) =>
			listeners.set(type, listener),
		sessionStorage: {
			setItem: (key: string, value: string) => {
				if (!storage) throw new Error('denied')
				stored.set(key, value)
			},
			removeItem: (key: string) => stored.delete(key),
		},
	}
	new Function(...Object.keys(page), TIDY_ADDRESS_BOOTSTRAP)(
		...Object.values(page),
	)
	return {
		window,
		stored,
		title: () => (window.dataLayer.at(-1) as IArguments)[1].page_title,
		at: () => location.href.replace(O, ''),
		go: (to: string) => history.pushState({}, '', to),
		/** The browser's own back button: the address changes, then it says so. */
		back: (to: string) => {
			go({}, '', to)
			listeners.get('popstate')?.()
		},
		/** The last address and referrer Google was told, if it was told any. */
		told: () => {
			const last = window.dataLayer.at(-1) as IArguments | undefined
			if (!last) return undefined
			const { page_location, page_referrer } = last[1]
			return [page_location, page_referrer].map((url?: string) =>
				url?.replace(O, ''),
			)
		},
	}
}

it('says it ran, for the page that has to run it itself', () => {
	expect(open('/posts').window.aihAddressTidied).toBe(true)
})

describe('an old confirm link', () => {
	it('hands the address over in the tab and keeps the rest', () => {
		const tab = open('/confirm?email=a%2Bb%40example.test&flow=course&gclid=1')
		const sent = new URL(tab.at(), O).searchParams.get('sent')
		expect(tab.at()).toBe(`/confirm?flow=course&gclid=1&sent=${sent}`)
		expect([...tab.stored]).toEqual([
			[`confirm-address:${sent}`, 'a+b@example.test'],
		])
		expect(tab.told()).toBeUndefined()
	})

	it('loses the address when the tab cannot store it', () => {
		const tab = open('/confirm?email=a%40example.test&flow=course', {
			storage: false,
		})
		expect(tab.at()).toBe('/confirm?flow=course')
	})
})

describe("the reader's id", () => {
	it('leaves the address and is kept for the cookie', () => {
		const tab = open('/posts?ck_subscriber_id=12&utm_source=mail#part')
		expect(tab.at()).toBe('/posts?utm_source=mail#part')
		expect(tab.window.aihReaderId).toBe('12')
		expect(tab.told()).toBeUndefined()
	})

	it.each(['/unsubscribed', '/preferences'])(
		'stays on %s with the hash it is checked against, and Google gets neither',
		(page) => {
			const path = `${page}?ck_subscriber_id=12&sh_kit=abc&updated=news`
			const tab = open(path)
			expect(tab.at()).toBe(path)
			expect(tab.told()).toEqual([`${page}?updated=news`, undefined])
		},
	)

	it.each([
		'/posts',
		'/',
		'/unsubscribed/x',
		'/preferences-x',
		'/x/preferences',
	])('leaves %s together with the hash', (page) => {
		const tab = open(`${page}?ck_subscriber_id=12&sh_kit=abc&utm_source=mail`)
		expect(tab.at()).toBe(`${page}?utm_source=mail`)
		expect(tab.window.aihReaderId).toBe('12')
		expect([...tab.stored]).toEqual([])
		expect(tab.told()).toBeUndefined()
	})

	it('is kept in the tab with the hash for a survey', () => {
		const tab = open(
			'/survey/one?ck_subscriber_id=12&sh_kit=abc&utm_source=mail',
		)
		expect(tab.at()).toBe('/survey/one?utm_source=mail')
		expect([...tab.stored]).toEqual([
			['reader-link:/survey/one', '{"subscriberId":"12","shKit":"abc"}'],
		])
		expect([...open('/survey/one?sh_kit=abc').stored]).toEqual([
			['reader-link:/survey/one', '{"shKit":"abc"}'],
		])
	})

	it('replaces the one the tab kept for a survey, with or without a hash', () => {
		const { stored } = open('/survey/one?ck_subscriber_id=12&sh_kit=abc')
		open('/survey/one', { stored })
		open('/survey/two?ck_subscriber_id=34', { stored })
		expect([...stored]).toEqual([
			['reader-link:/survey/one', '{"subscriberId":"12","shKit":"abc"}'],
		])
		open('/survey/one?ck_subscriber_id=34', { stored })
		expect([...stored]).toEqual([])
	})
})

describe('what Google is told', () => {
	it.each([
		['/unsubscribe?t=c1.a.b&utm_source=x', '/unsubscribe?utm_source=x'],
		['/ask/one?pt=c1.a.b', '/ask/one'],
		['/activate?user_code=ABCD', '/activate'],
		['/team-invoice/confirm/c1.a.b', '/team-invoice/confirm/removed'],
		['/invoices/abc?x=1', '/invoices/removed?x=1'],
		['/transfer/abc', '/transfer/removed'],
		['/profile/abc', '/profile/removed'],
		['/certificates/abc?x=1', '/certificates/removed?x=1'],
		['/purchases/abc', '/purchases/removed'],
		[
			'/thanks/purchase?session_id=cs_1&provider=stripe',
			'/thanks/purchase?provider=stripe',
		],
		['/welcome?purchaseId=p', '/welcome'],
		[
			'/welcome?purchaseId=p&buyPathId=cs_1&buyPathWaited=0',
			'/welcome?buyPathWaited=0',
		],
		[
			'/subscribe/verify-login?productId=a&couponId=b&usedCouponId=c&upgradeFromPurchaseId=d&cancelUrl=%2Fx%3Fcoupon%3De&checkoutUrl=https%3A%2F%2Felsewhere.example%2Ff&ip_address=192.0.2.1&organizationId=g',
			'/subscribe/verify-login?productId=a',
		],
		[
			'/subscribe/price-went-up?shownTotalCents=1&totalCents=2&cancelUrl=%2Fx',
			'/subscribe/price-went-up',
		],
		['/oauth/authorize/consent?ticket=abc', '/oauth/authorize/consent'],
		['/?code=d&coupon=c&utm_campaign=sale', '/?utm_campaign=sale'],
		['/posts?who=a%40example.test&gclid=1', '/posts?gclid=1'],
		['/login?callbackUrl=%2Funsubscribe%3Ft%3Dc1.a.b', '/login'],
	])('of %s', (path, told) => {
		const tab = open(path)
		expect(tab.at()).toBe(path)
		expect(tab.told()).toEqual([told, undefined])
	})

	it('of the page before', () => {
		const tab = open('/posts', { referrer: `${O}/unsubscribe?t=c1.a.b` })
		expect(tab.told()).toEqual(['/posts', '/unsubscribe'])
	})

	it.each([
		'/videos/one?t=90',
		'/videos/one?t=1h2m3s',
		'/posts?utm_source=mail&utm_campaign=x&gclid=1',
	])('is nothing for %s', (path) => {
		const tab = open(path, { referrer: 'https://search.example/?t=c1.a.b' })
		expect(tab.at()).toBe(path)
		expect(tab.told()).toBeUndefined()
	})
})

describe('a move inside the site', () => {
	it('is left to Google between normal pages', () => {
		const tab = open('/posts')
		tab.go('/videos/one?t=90')
		expect(tab.told()).toBeUndefined()
	})

	it('is told again once an address had something personal', () => {
		const tab = open('/posts')
		tab.go('/unsubscribe?t=c1.a.b')
		expect(tab.told()).toEqual(['/unsubscribe', '/posts'])
		tab.go('/newsletter')
		expect(tab.told()).toEqual(['/newsletter', '/unsubscribe'])
		tab.go('/posts')
		expect(tab.told()).toEqual(['/posts', '/newsletter'])
	})
})

describe('going back', () => {
	it('is told when either address had something personal', () => {
		const tab = open('/unsubscribe?t=c1.a.b')
		tab.go('/posts')
		tab.back('/unsubscribe?t=c1.a.b')
		expect(tab.told()).toEqual(['/unsubscribe', '/posts'])
		tab.back('/newsletter')
		expect(tab.told()).toEqual(['/newsletter', '/unsubscribe'])
	})
})

describe('the title', () => {
	it('is another one on a certificate and on the page after it', () => {
		const tab = open('/certificates/abc')
		expect(tab.title()).toBe('AI Hero')
		tab.go('/posts')
		expect(tab.title()).toBe('AI Hero')
		tab.go('/newsletter')
		expect(tab.title()).toBeUndefined()
		tab.go('/certificates/abc')
		expect(tab.title()).toBe('AI Hero')
	})

	it('is left to Google anywhere else', () => {
		expect(open('/invoices/abc').title()).toBeUndefined()
	})
})

describe('what passes on dataLayer', () => {
	it.each([
		[
			`https://elsewhere.example/share?url=${encodeURIComponent(`${O}/certificates/abc`)}&via=x`,
			`https://elsewhere.example/share?url=${encodeURIComponent(`${O}/certificates/removed`)}&via=x`,
		],
		[
			`https://elsewhere.example/post?text=${encodeURIComponent(`by us\n\n${O}/profile/abc`)}`,
			`https://elsewhere.example/post?text=by+us%0A%0A${encodeURIComponent(`${O}/profile/removed`)}`,
		],
	])('is cleaned in a share link: %s', (link, told) => {
		const { window } = open('/posts')
		window.dataLayer.push({ 'gtm.elementUrl': link })
		expect(window.dataLayer.at(-1)).toEqual({ 'gtm.elementUrl': told })
	})

	it('leaves a share link to a normal page as it is', () => {
		const { window } = open('/posts')
		const link = `https://elsewhere.example/share?text=a%20b&url=${O}/posts`
		window.dataLayer.push({ 'gtm.elementUrl': link })
		expect(window.dataLayer.at(-1)).toEqual({ 'gtm.elementUrl': link })
	})

	it('is cleaned when Google reads the address itself', () => {
		const { window } = open('/posts')
		const moved = {
			event: 'gtm.historyChange-v2',
			'gtm.oldUrl': `${O}/unsubscribe?t=c1.a.b`,
			'gtm.newUrl': `${O}/login?callbackUrl=%2F&utm_source=mail`,
			'gtm.elementUrl': 'https://elsewhere.example/?code=1',
		}
		window.dataLayer.push(moved)
		expect(window.dataLayer.at(-1)).toBe(moved)
		expect(moved).toEqual({
			event: 'gtm.historyChange-v2',
			'gtm.oldUrl': `${O}/unsubscribe`,
			'gtm.newUrl': `${O}/login?utm_source=mail`,
			'gtm.elementUrl': 'https://elsewhere.example/?code=1',
		})
	})

	it('is cleaned in an event without changing the values of the caller', () => {
		const { window } = open('/posts')
		const callback = () => {}
		const values = {
			page_path: '/welcome?purchaseId=p',
			amount: 5,
			items: ['a'],
			event_callback: callback,
		}
		window.dataLayer.push(['event', 'made_up', values])
		expect(window.dataLayer.at(-1)).toEqual([
			'event',
			'made_up',
			{ ...values, page_path: '/welcome' },
		])
		expect(values.page_path).toBe('/welcome?purchaseId=p')
	})
})
