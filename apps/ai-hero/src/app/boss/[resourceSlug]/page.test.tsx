// @vitest-environment happy-dom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mysqlTable } from '@/db/mysql-table'
import { prices, products } from '@/db/schema'
import { DrizzleAdapter } from '@coursebuilder/adapter-drizzle'
import { couponSchema } from '@coursebuilder/core/schemas'
import { getTableColumns } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/mysql-proxy'

const mocks = vi.hoisted(() => ({
	connection: vi.fn(async () => undefined),
	getPage: vi.fn(),
	getCachedDefaultCoupon: vi.fn(),
	getCachedWorkshopProduct: vi.fn(),
	getDefaultCoupon: vi.fn(),
	getProduct: vi.fn(),
	sendAnEmail: vi.fn(),
	scheduleProductEvents: vi.fn(),
}))

vi.mock('@/components/layout-client', () => ({
	default: ({ children }: React.PropsWithChildren) => <>{children}</>,
}))
vi.mock('@/db', () => ({
	courseBuilderAdapter: {
		getDefaultCoupon: mocks.getDefaultCoupon,
		getProduct: mocks.getProduct,
	},
}))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('next/server', async (importOriginal) => ({
	...(await importOriginal<typeof import('next/server')>()),
	connection: mocks.connection,
}))
vi.mock('@/lib/subscriber-marketing/product-events-live', () => ({
	scheduleProductEvents: mocks.scheduleProductEvents,
}))
vi.mock('@/emails/basic-email', () => ({ default: () => null }))
vi.mock('@/server/logger', () => ({
	log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))
vi.mock('@/server/redis-client', () => ({ redis: {} }))
vi.mock('@coursebuilder/utils/send-an-email', () => ({
	sendAnEmail: mocks.sendAnEmail,
}))
vi.mock('@upstash/ratelimit', () => ({
	Ratelimit: class {
		static slidingWindow() {
			return {}
		}
		async limit() {
			return { success: true, limit: 3, remaining: 2, reset: 0 }
		}
	},
}))
vi.mock('@/lib/pages-query', () => ({ getPage: mocks.getPage }))
vi.mock('@/lib/default-coupon', () => ({
	getCachedDefaultCoupon: mocks.getCachedDefaultCoupon,
}))
vi.mock('@/lib/cohorts-query', () => ({ getCachedCohort: async () => null }))
vi.mock('@/lib/workshops-query', () => ({
	getCachedWorkshopProduct: mocks.getCachedWorkshopProduct,
}))
vi.mock('@/components/mdx/mdx-components', () => ({
	DiscountCountdown: ({ date }: { date: Date }) => (
		<time dateTime={date.toISOString()}>Countdown</time>
	),
}))
vi.mock('@/utils/compile-mdx', () => ({
	compileMDX: async (
		body: string,
		{
			HasDiscount,
			DiscountAmount,
			DiscountCountdown,
			DiscountDeadline,
		}: {
			HasDiscount: React.ComponentType<React.PropsWithChildren>
			DiscountAmount: React.ComponentType
			DiscountCountdown: React.ComponentType
			DiscountDeadline: React.ComponentType
		},
	) => ({
		content: (
			<>
				<p>{body}</p>
				<HasDiscount>
					<span data-discount-label="">Save</span>
				</HasDiscount>
				<span data-discount-amount="">
					<DiscountAmount />
				</span>
				<DiscountCountdown />
				<DiscountDeadline />
			</>
		),
	}),
}))

import BossPage, { generateMetadata } from './page'

const slug = 'ai-coding-crash-course'
const starts = '2026-12-07T08:00:00Z'
const expires = '2026-12-22T08:00:00.000Z'
const couponRow = {
	id: 'coupon-test',
	createdAt: null,
	restrictedToProductId: 'product-ma254',
	default: true,
	status: 1,
	maxUses: -1,
	amountDiscount: 15000,
	percentageDiscount: null,
	expires: new Date(expires),
}
const parsedCoupon = couponSchema.parse(couponRow)
const renderPage = (resourceSlug = slug) =>
	BossPage({ params: Promise.resolve({ resourceSlug }) })
const render = async (resourceSlug?: string) =>
	renderToStaticMarkup(await renderPage(resourceSlug))

beforeEach(() => {
	mocks.getPage.mockImplementation(async (pageSlug: string) => ({
		fields: {
			title: 'Ask your boss',
			body: `CMS letter: ${pageSlug}`,
			state: 'published',
			visibility: 'public',
		},
	}))
	mocks.getCachedWorkshopProduct.mockResolvedValue({ id: 'other-product' })
	mocks.getCachedDefaultCoupon.mockResolvedValue(null)
	mocks.getDefaultCoupon.mockResolvedValue({ defaultCoupon: parsedCoupon })
	mocks.getProduct.mockResolvedValue({ price: { unitAmount: '299.00' } })
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(new Date(starts))
})

afterEach(() => {
	vi.clearAllMocks()
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

describe('hidden boss letters', () => {
	const metadataTitle = async () =>
		(
			await generateMetadata(
				{ params: Promise.resolve({ resourceSlug: 'other-workshop' }) },
				Promise.resolve({}) as any,
			)
		).title
	const serve = (
		overrides: Record<string, { state?: string; visibility?: string }>,
	) =>
		mocks.getPage.mockImplementation(async (pageSlug: string) => ({
			fields: {
				title: `Title: ${pageSlug}`,
				body: `CMS letter: ${pageSlug}`,
				state: 'published',
				visibility: 'public',
				...overrides[pageSlug],
			},
		}))

	it.each([
		{ state: 'draft' },
		{ state: 'archived' },
		{ state: 'deleted' },
		{ visibility: 'private' },
	])('falls back to the generic letter for %j', async (hidden) => {
		serve({ 'boss-other-workshop': hidden })
		const html = await render('other-workshop')
		expect(html).toContain('CMS letter: boss-letter')
		expect(html).not.toContain('boss-other-workshop')
		expect(await metadataTitle()).toBe('Title: boss-letter')
	})

	it('404s when the generic letter is hidden too', async () => {
		serve({
			'boss-other-workshop': { state: 'draft' },
			'boss-letter': { state: 'draft' },
		})
		await expect(render('other-workshop')).rejects.toThrow('NEXT_HTTP_ERROR')
		expect(await metadataTitle()).toBeUndefined()
	})

	it('still serves an unlisted letter', async () => {
		serve({ 'boss-other-workshop': { visibility: 'unlisted' } })
		expect(await render('other-workshop')).toContain(
			'CMS letter: boss-other-workshop',
		)
	})
})

describe('Crash Course CMS boss letter', () => {
	it('uses the parsed production coupon shape and keeps manager copy outside the copied letter', async () => {
		expect(parsedCoupon.percentageDiscount).toBe(0)
		const html = await render()
		expect(mocks.getPage).toHaveBeenCalledWith(`boss-${slug}`)
		expect(mocks.getDefaultCoupon).toHaveBeenCalledWith(['product-ma254'])
		expect(mocks.getProduct).toHaveBeenCalledWith('product-ma254', false)
		expect(html).toContain(`CMS letter: boss-${slug}`)
		expect(html).toContain('<span data-discount-amount="">$150</span>')
		expect(html).toContain(expires)
		expect(html).toContain('December 21, 2026 (PT)')
		expect(html).toContain('The sale ends December 21 at 11:59 pm Pacific.')
		expect(html).toContain('or $745 for five')
		expect(html).toMatch(
			/<input[^>]*id="invoiceSeatCount"[^>]*min="2"[^>]*max="1000"[^>]*required=""/,
		)
		expect(html).not.toContain('id="teamSize"')
		expect(html).toContain('Request team invoice')
		expect(html.match(/\$149 USD/g)).toHaveLength(1)
		expect(html).toContain(
			'Request an invoice by then to keep the sale price even if your company pays later.',
		)
		expect(html.indexOf('</article>')).toBeLessThan(
			html.indexOf('For managers'),
		)
		expect(html).toContain('Net 30')
		expect(html).not.toContain('W-9')
		expect(html).not.toContain('—')
	})

	it('puts the primary self-serve CTA before the custom-terms form, outside the copied letter', async () => {
		const container = document.createElement('div')
		container.innerHTML = await render()
		const manager = container.querySelector(
			'section[aria-labelledby="manager-heading"]',
		)
		const cta = manager?.querySelector<HTMLAnchorElement>(
			'a[href="/workshops/ai-coding-crash-course/for-teams#invoice"]',
		)
		expect(cta?.textContent).toBe('Request an invoice for 2–100 seats')
		expect(cta?.classList.contains('bg-accent-fill')).toBe(true)
		expect(cta?.nextElementSibling?.textContent).toContain('custom terms')
		expect(manager?.querySelector('a[href="/team-quote"]')).toBeTruthy()
		expect(manager?.querySelector('a[href$="#seats"]')).toBeTruthy()
		expect(container.querySelector('a[href="#manager-heading"]')).toBeTruthy()
		expect(container.querySelector('article')?.textContent).not.toContain(
			'Request an invoice for 2–100 seats',
		)
	})

	it('links one-seat card buyers to the course and their editable invoices', async () => {
		const html = await render()
		const oneSeat = html.match(/Buying one seat\?<\/dt>(<dd>.*?<\/dd>)/)?.[1]
		expect(oneSeat).toMatch(
			/<a href="\/workshops\/ai-coding-crash-course"[^>]*>Buy it on the course page<\/a>/,
		)
		expect(oneSeat).toMatch(
			/<a href="\/invoices"[^>]*>aihero\.dev\/invoices<\/a>/,
		)
		expect(oneSeat?.replace(/<[^>]+>/g, '')).toBe(
			'Buy it on the course page with a personal or company card. After checkout, download an invoice with your company name and billing address from aihero.dev/invoices for your expense claim.',
		)
	})

	it('renders the sale using what the real catalog adapter returns for a decimal SQL row', async () => {
		const productRow = {
			id: 'product-ma254',
			name: 'AI Coding Crash Course',
			fields: { slug },
			createdAt: null,
			status: 1,
		}
		const priceRow = {
			id: 'price-fixture',
			productId: productRow.id,
			unitAmount: '299.00',
			status: 1,
			createdAt: null,
			fields: {},
		}
		function values(
			table: typeof products | typeof prices,
			row: Record<string, unknown>,
		) {
			return Object.keys(getTableColumns(table)).map((key) => row[key] ?? null)
		}
		const sqlRead = vi.fn(async (sql: string) => {
			if (sql.includes('from `AI_Price`'))
				return { rows: [values(prices, priceRow)] }
			if (sql.includes('from `AI_Product`'))
				return { rows: [values(products, productRow)] }
			throw new Error(`Unexpected query: ${sql}`)
		})
		const db = drizzle(sqlRead, { schema: { products } })
		vi.spyOn(db.query.products, 'findFirst').mockResolvedValue(
			Object.assign({} as typeof products.$inferSelect, productRow),
		)
		// The proxy provides the same MySQL query surface without a live connection.
		const adapter = DrizzleAdapter(
			db as unknown as typeof import('@/db').db,
			mysqlTable,
		)
		mocks.getProduct.mockImplementationOnce(async (id, withResources) => {
			const product = await adapter.getProduct(id, withResources)
			expect(product?.price?.unitAmount).toBe(299)
			return product
		})
		expect(await render()).toContain('$149 USD')
		expect(
			sqlRead.mock.calls.some(([sql]) => sql.includes('from `AI_Price`')),
		).toBe(true)
	})

	it.each([expires, '2026-12-22T08:00:00Z', '2026-12-22T07:59:59.999Z'])(
		'matches the raw fixed-amount coupon with expiry %s',
		async (serializedExpiry) => {
			mocks.getDefaultCoupon.mockResolvedValueOnce({
				defaultCoupon: { ...couponRow, expires: serializedExpiry },
			})
			expect(await render()).toContain('$149 USD')
		},
	)

	it('leaves DiscountAmount empty when another slug has no coupon', async () => {
		const html = await render('other-workshop')
		expect(mocks.getCachedDefaultCoupon).toHaveBeenCalledWith(['other-product'])
		expect(mocks.getDefaultCoupon).not.toHaveBeenCalled()
		expect(mocks.connection).not.toHaveBeenCalled()
		expect(html).toContain('CMS letter: boss-other-workshop')
		expect(html).toContain('<span data-discount-amount=""></span>')
		expect(html).not.toContain('Countdown')
		expect(html).not.toContain('Request a team invoice')
	})

	it('reads fresh data across both sale boundaries without using the shared coupon cache', async () => {
		vi.setSystemTime(new Date('2026-12-07T07:59:59.999Z'))
		mocks.getDefaultCoupon.mockResolvedValueOnce(null)
		const before = await render()
		expect(before).toContain('$299 USD')
		expect(before).not.toContain('$149 USD')

		vi.setSystemTime(new Date(starts))
		expect(await render()).toContain('$149 USD')
		vi.setSystemTime(new Date('2026-12-22T07:59:59.999Z'))
		expect(await render()).toContain('$149 USD')

		vi.setSystemTime(new Date(expires))
		// The adapter's inclusive query can still return the coupon at this instant.
		mocks.getProduct.mockResolvedValueOnce({ price: { unitAmount: 319.5 } })
		const after = await render()
		expect(after).toContain('$319.50 USD')
		expect(after).toContain('Volume pricing starts at five seats')
		expect(after).not.toContain('Countdown')
		expect(after).not.toContain('$149 USD')
		expect(mocks.connection).toHaveBeenCalledTimes(4)
		expect(mocks.getDefaultCoupon).toHaveBeenCalledTimes(4)
		expect(mocks.getCachedDefaultCoupon).not.toHaveBeenCalled()
	})

	it.each(['getDefaultCoupon', 'getProduct'] as const)(
		'renders the letter and manager form without pricing if %s throws',
		async (query) => {
			mocks[query].mockRejectedValueOnce(new Error('db unavailable'))
			const html = await render()
			expect(html).toContain(`CMS letter: boss-${slug}`)
			expect(html).toContain('For managers')
			expect(html).toContain('Request team invoice')
			expect(html).not.toContain('Price and timing')
			expect(html).not.toContain('data-discount-label')
			expect(html).not.toContain('Countdown')
		},
	)

	it.each([
		['2026-08-25T07:00:00.000Z', 'August 24, 2026 (PT)'],
		['2026-08-25T19:00:00.000Z', 'August 25, 2026 (PT)'],
	])(
		'formats a non-campaign boss deadline in Pacific: %s',
		async (expiry, label) => {
			mocks.getCachedDefaultCoupon.mockResolvedValueOnce({
				defaultCoupon: { ...parsedCoupon, expires: new Date(expiry) },
			})
			const html = await render('other-workshop')
			expect(html).toContain(label)
			expect(html).toContain(expiry)
		},
	)

	it('shows the sale when the matching coupon is active before the planned launch', async () => {
		vi.setSystemTime(new Date('2026-12-05T12:00:00Z'))
		const html = await render()
		expect(html).toContain('$149 USD')
		expect(html).not.toContain('December 7')
	})

	it('shows standard terms and no letter discount for an inactive coupon', async () => {
		mocks.getDefaultCoupon.mockResolvedValueOnce({
			defaultCoupon: { ...parsedCoupon, status: 0 },
		})
		const html = await render()
		expect(html).toContain('$299 USD')
		expect(html).toContain('<span data-discount-amount=""></span>')
		expect(html).not.toContain('data-discount-label')
		expect(html).not.toContain('Countdown')
		expect(html).not.toContain('December 21, 2026')
		expect(html).not.toContain('$149 USD')
	})

	it.each([
		{ restrictedToProductId: null },
		{ amountDiscount: 10000 },
		{ expires: new Date('2026-12-22T07:59:59Z') },
	])(
		'omits manager pricing when the letter shows a different coupon: %j',
		async (change) => {
			mocks.getDefaultCoupon.mockResolvedValueOnce({
				defaultCoupon: { ...parsedCoupon, ...change },
			})
			const html = await render()
			expect(html).toContain('data-discount-label=""')
			expect(html).toContain('Countdown')
			expect(html).not.toContain('Price and timing')
			expect(html).not.toContain('$299 USD')
			expect(html).not.toContain('$149 USD')
		},
	)

	it('omits the $149 price if the catalog price has changed even with the campaign coupon', async () => {
		mocks.getProduct.mockResolvedValueOnce({ price: { unitAmount: 319 } })
		const html = await render()
		expect(html).toContain('data-discount-label=""')
		expect(html).not.toContain('Price and timing')
	})

	it('sends a form-built request through the real timed action to the support mail boundary', async () => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
		const container = document.createElement('div')
		document.body.append(container)
		const root = createRoot(container)
		try {
			vi.setSystemTime(new Date('2026-12-22T07:59:51Z'))
			const page = await renderPage()
			await act(async () => root.render(page))
			const fields = {
				name: 'Test Buyer',
				email: 'buyer@example.test',
				companyName: 'Example Company',
				invoiceSeatCount: '50',
				message: 'Please invoice us for Crash Course seats.',
			}
			await act(async () => {
				for (const [id, value] of Object.entries(fields)) {
					const field = container.querySelector<
						HTMLInputElement | HTMLTextAreaElement
					>(`#${id}`)!
					Object.getOwnPropertyDescriptor(
						Object.getPrototypeOf(field),
						'value',
					)?.set?.call(field, value)
					field.dispatchEvent(new Event('input', { bubbles: true }))
					field.dispatchEvent(new Event('change', { bubbles: true }))
				}
			})
			vi.setSystemTime(new Date('2026-12-22T07:59:55Z'))
			await act(async () => {
				container
					.querySelector('form')!
					.dispatchEvent(
						new Event('submit', { bubbles: true, cancelable: true }),
					)
			})
			expect(mocks.sendAnEmail).toHaveBeenCalledTimes(1)
			expect(mocks.sendAnEmail).toHaveBeenCalledWith(
				expect.objectContaining({
					Subject:
						'Crash Course team invoice request from Example Company (50 seats)',
					To: 'test@example.com',
					ReplyTo: 'buyer@example.test',
				}),
			)
			const body = mocks.sendAnEmail.mock.calls[0]![0].componentProps.body
			expect(body).toContain('Crash Course seats requested: 50')
			expect(body).toContain('"requestKind":"invoice"')
			expect(body).toContain('"products":["ai_coding_crash_course"]')
			expect(body).toContain('"learnerSeats":50')
			expect(body).toContain('Received (Pacific): 2026-12-21 11:59:55 PM PST')
			expect(body).toContain('Form Load Time: 2026-12-22T07:59:51.000Z')
			expect(body).toContain(
				'Source (from form): ai-coding-crash-course-team-invoice',
			)
			expect(body).toContain('URL: /boss/ai-coding-crash-course')
			expect(body).not.toContain('Team Size:')
			expect(mocks.scheduleProductEvents).toHaveBeenCalledWith(
				expect.any(Function),
				[
					expect.objectContaining({
						_tag: 'TeamIntent',
						intent: 'seats',
						sourceId: 'team-inquiry',
					}),
				],
			)
		} finally {
			await act(async () => root.unmount())
			container.remove()
		}
	})
})

const courseUrl = 'https://www.aihero.dev/workshops/ai-coding-crash-course'
const salePlain = [
	'Could I use $149 of my training budget for Matt Pocock’s AI Coding Crash Course? It’s self-paced. I’ll use it to break our next feature into small tasks and review the agent’s changes against acceptance criteria. I can share the workflow with the team afterward.',
	'The standard price is $299. The US sale ends December 21 at 11:59 pm Pacific. I can download a company invoice after paying by card.',
	`Course details: ${courseUrl}`,
].join('\n\n')

function soloParagraphs(html: string) {
	const container = document.createElement('div')
	container.innerHTML = html
	return Array.from(
		container.querySelectorAll(
			'article[data-solo-letter] [data-letter-body] p',
		),
	).map((p) => p.textContent)
}

describe('Crash Course one-seat letter', () => {
	it('leads with a one-seat letter naming the sale price, deadline and course, then keeps the team letter', async () => {
		const html = await render()
		const solo = html.indexOf('data-solo-letter')
		expect(solo).toBeGreaterThan(-1)
		expect(solo).toBeLessThan(html.indexOf('Asking for your team'))
		expect(html.indexOf('Asking for your team')).toBeLessThan(
			html.indexOf(`CMS letter: boss-${slug}`),
		)
		expect(soloParagraphs(html)).toEqual([
			...salePlain.split('\n\n').slice(0, 2),
			'Course details',
		])
		expect(html).toMatch(
			new RegExp(`<a href="${courseUrl}">Course details</a>`),
		)
		expect(html).not.toContain('—')
	})

	it('names the list price after the sale and no amount under another coupon', async () => {
		vi.setSystemTime(new Date(expires))
		mocks.getProduct.mockResolvedValueOnce({ price: { unitAmount: 319.5 } })
		const after = soloParagraphs(await render())
		expect(after[0]).toMatch(/^Could I use \$319\.50 of my training budget/)
		expect(after[1]).toBe(
			'I can pay by card and download a company invoice afterward.',
		)
		expect(after.join(' ')).not.toMatch(/\$149|December 21/)

		vi.setSystemTime(new Date(starts))
		mocks.getDefaultCoupon.mockResolvedValueOnce({
			defaultCoupon: { ...parsedCoupon, amountDiscount: 10000 },
		})
		const otherCoupon = soloParagraphs(await render())
		expect(otherCoupon[0]).toMatch(/^Could I use some of my training budget/)
		expect(otherCoupon.join(' ')).not.toMatch(/\$\d/)
	})

	it('still offers the letter, without a price, when pricing cannot be read', async () => {
		mocks.getProduct.mockRejectedValueOnce(new Error('db unavailable'))
		const paragraphs = soloParagraphs(await render())
		expect(paragraphs[0]).toMatch(/^Could I use some of my training budget/)
		expect(paragraphs.join(' ')).not.toMatch(/\$\d/)
	})

	describe('copying', () => {
		let written: Record<string, Blob>[] = []
		let writtenText: string[] = []

		beforeEach(() => {
			written = []
			writtenText = []
			vi.stubGlobal(
				'ClipboardItem',
				class {
					constructor(items: Record<string, Blob>) {
						written.push(items)
					}
				},
			)
			Object.defineProperty(navigator, 'clipboard', {
				configurable: true,
				value: {
					write: vi.fn(async () => undefined),
					writeText: vi.fn(async (value: string) => {
						writtenText.push(value)
					}),
				},
			})
		})

		async function mount() {
			vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
			const container = document.createElement('div')
			document.body.append(container)
			const root = createRoot(container)
			const page = await renderPage()
			await act(async () => root.render(page))
			const click = async (label: string) => {
				const button = Array.from(container.querySelectorAll('button')).find(
					(b) => b.textContent === label,
				)!
				expect(button).toBeDefined()
				await act(async () => {
					button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
				})
			}
			const unmount = async () => {
				await act(async () => root.unmount())
				container.remove()
			}
			return { container, click, unmount }
		}

		it('puts plain text with the full URL and a rich version on the clipboard', async () => {
			const { click, unmount } = await mount()
			try {
				await click('Copy letter')
				expect(written).toHaveLength(1)
				expect(await written[0]!['text/plain']!.text()).toBe(salePlain)
				const html = await written[0]!['text/html']!.text()
				expect(html).toContain(
					`<p>Course details: <a href="${courseUrl}">${courseUrl}</a></p>`,
				)
				expect(html).toContain(
					'The US sale ends December 21 at 11:59 pm Pacific.',
				)
			} finally {
				await unmount()
			}
		})

		it('falls back to plain text when the browser refuses rich text', async () => {
			vi.mocked(navigator.clipboard.write).mockRejectedValueOnce(
				new Error('NotAllowedError'),
			)
			const { click, unmount } = await mount()
			try {
				await click('Copy letter')
				expect(writtenText).toEqual([salePlain])
			} finally {
				await unmount()
			}
		})

		it('offers manual copying if clipboard permissions are denied', async () => {
			vi.mocked(navigator.clipboard.write).mockRejectedValueOnce(
				new Error('denied'),
			)
			vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(
				new Error('denied'),
			)
			const { container, click, unmount } = await mount()
			try {
				await click('Copy letter')
				expect(
					container.querySelector('[role="alert"]')?.textContent,
				).toContain('copy it manually')
			} finally {
				await unmount()
			}
		})

		it('copies the standard wording from a tab left open past the sale close', async () => {
			vi.setSystemTime(new Date('2026-12-22T07:59:59.000Z'))
			const { click, unmount } = await mount()
			try {
				vi.setSystemTime(new Date(expires))
				await click('Copy letter')
				const plain = await written[0]!['text/plain']!.text()
				expect(plain).toMatch(/^Could I use \$299 of my training budget/)
				expect(plain).not.toMatch(/\$149|December 21/)
				expect(plain).toContain(courseUrl)
			} finally {
				await unmount()
			}
		})

		it('copies the team letter without the button label', async () => {
			const { click, unmount } = await mount()
			try {
				await click('Copy')
				const plain = await written[0]!['text/plain']!.text()
				expect(plain).toContain(`CMS letter: boss-${slug}`)
				expect(plain).not.toMatch(/^Copy/)
				expect(plain).not.toContain('Copy letter')
			} finally {
				await unmount()
			}
		})
	})
})

describe('Software Factories team letter', () => {
	const factories = 'software-factories-for-real-engineers-xdy1m'

	it('keeps the self-paced request and full team URL in the copyable letter', async () => {
		const html = await render(factories)
		const container = document.createElement('div')
		container.innerHTML = html
		const letter = container.querySelector('[data-letter-body]')?.textContent
		expect(letter).toContain('Software Factories for Real Engineers')
		expect(letter).toContain('start anytime')
		expect(letter).toContain('self-paced')
		expect(letter).toContain('lessons, exercises, and recorded office hours')
		expect(letter).toContain('Volume pricing starts at five seats')
		expect(letter).toContain(
			'https://www.aihero.dev/for-your-team#software-factories',
		)
		expect(letter).not.toContain('For managers')
		expect(html).not.toMatch(
			/live office hours|waitlist|cohort|Countdown|Crash Course/i,
		)
		expect(mocks.getPage).not.toHaveBeenCalled()
		expect(mocks.getCachedDefaultCoupon).not.toHaveBeenCalled()
		expect(mocks.getDefaultCoupon).not.toHaveBeenCalled()
	})

	it('links managers to quotes, invoicing and reporting without promising post-close card checkout', async () => {
		const container = document.createElement('div')
		container.innerHTML = await render(factories)
		expect(container.querySelector('a[href="#manager-heading"]')).toBeTruthy()
		expect(container.textContent).not.toMatch(/pay by card/i)
		const manager = container.querySelector(
			'section[aria-labelledby="manager-heading"]',
		)
		expect(manager?.textContent).toContain(
			'Track learner progress and download CSV reports',
		)
		for (const [href, label] of [
			['/for-your-team#software-factories', 'request an invoice'],
			['/team-quote?product=software-factories', 'printable quote'],
			['/for-your-team#c5-team-invoice', 'Net 30 invoice'],
			['/team', 'team dashboard'],
		]) {
			expect(
				manager?.querySelector(`a[href="${href}"]`)?.textContent,
			).toContain(label)
		}
	})
})
