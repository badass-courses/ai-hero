import { existsSync, globSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

/*
 * What we tell Google Analytics about an event stays readable there for a long
 * time. This reads the source of the app, of our packages and of the installed
 * Course Builder packages with their patches, and checks that no event holds a
 * coupon or an email address. It also sends a made-up checkout to see what is
 * in it. Course Builder has the same check for its sites.
 */

const app = fileURLToPath(new URL('../../', import.meta.url))
const courseBuilder = join(app, 'node_modules/@coursebuilder')

/** `dist` is what the site runs. Some packages come without a `src`. */
function sourceFiles() {
	const installed = globSync('*', { cwd: courseBuilder }).flatMap((name) =>
		['src', 'dist'].map((folder) => join(courseBuilder, name, folder)),
	)
	const ours = globSync('../../packages/*/src', { cwd: app }).map((folder) =>
		join(app, folder),
	)
	return [join(app, 'src'), ...ours, ...installed]
		.filter((folder) => existsSync(folder))
		.flatMap((folder) =>
			globSync('**/*.{ts,tsx,js,mjs}', { cwd: folder })
				.filter(
					(file) =>
						!/\.d\.ts$|\.test\.|\.stories\./.test(file) &&
						!file.split(sep).some((part) => /^(test|__tests__)$/.test(part)),
				)
				.map((file) => join(folder, file)),
		)
}

/** What sends an event, in the browser or on the server. */
const sends = /(^|\.)(track|defaultTrack|gaEvent|gtag|sendGA4Event)$/
const kept = /coupon|e_?mail(_?address)?$/i

/** Where an event holds something it shouldn't, as `file:line`. */
function keptValues(file: string, text: string): string[] {
	const source = ts.createSourceFile(
		file,
		text,
		ts.ScriptTarget.Latest,
		true,
		/\.(tsx|m?js)$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
	)
	/** Names in this file that got such a value. */
	const holders = new Set<string>()
	const holds = (node: ts.Node): boolean => {
		if (ts.isPropertyAssignment(node))
			return kept.test(node.name.getText()) || holds(node.initializer)
		if (ts.isPropertyAccessExpression(node))
			return kept.test(node.name.text) || holds(node.expression)
		if (ts.isElementAccessExpression(node))
			return (
				kept.test(node.argumentExpression.getText()) || holds(node.expression)
			)
		if (ts.isIdentifier(node))
			return kept.test(node.text) || holders.has(node.text)
		// A condition says something about a value without handing it on.
		if (ts.isConditionalExpression(node))
			return holds(node.whenTrue) || holds(node.whenFalse)
		return Boolean(ts.forEachChild(node, (child) => holds(child) || undefined))
	}
	const learn = (node: ts.Node) => {
		if (
			ts.isVariableDeclaration(node) &&
			ts.isIdentifier(node.name) &&
			node.initializer &&
			ts.isObjectLiteralExpression(node.initializer) &&
			holds(node.initializer)
		)
			holders.add(node.name.text)
		if (
			ts.isBindingElement(node) &&
			kept.test((node.propertyName ?? node.name).getText())
		)
			holders.add(node.name.getText())
		ts.forEachChild(node, learn)
	}
	let before = -1
	while (before < holders.size) {
		before = holders.size
		learn(source)
	}
	const found = new Set<string>()
	const report = (node: ts.Node) => {
		const { line } = source.getLineAndCharacterOfPosition(node.getStart())
		found.add(`${file}:${line + 1}`)
	}
	const visit = (node: ts.Node) => {
		if (
			ts.isCallExpression(node) &&
			sends.test(node.expression.getText()) &&
			node.arguments.some(holds)
		)
			report(node)
		// `trackProps` in JSX, and as built JavaScript has it.
		if (
			(ts.isJsxAttribute(node) || ts.isPropertyAssignment(node)) &&
			node.name.getText() === 'trackProps' &&
			node.initializer &&
			holds(node.initializer)
		)
			report(node)
		ts.forEachChild(node, visit)
	}
	visit(source)
	return [...found]
}

describe('events for Google Analytics', () => {
	it('hold no coupon and no email address, in the app or its packages', () => {
		const sending = sourceFiles().flatMap((file) => {
			const text = readFileSync(file, 'utf8')
			return /\b(track|gaEvent|gtag|sendGA4Event|trackProps)\b/.test(text)
				? [{ file, text }]
				: []
		})
		expect(
			sending.flatMap(({ file, text }) =>
				keptValues(file.replace(app, ''), text),
			),
		).toEqual([])

		const files = sending.map(({ file }) => file)
		expect(files.length).toBeGreaterThan(30)
		// Course Builder's Buy button, which sends one too.
		for (const file of ['src/pricing/pricing.tsx', 'dist/pricing/pricing.js'])
			expect(files).toContain(join(courseBuilder, 'commerce-next', file))
	}, 30_000)

	it.each([
		['a field', `track('sold', { coupon: id })`],
		['a value', `track('sold', { offer: price.usedCouponId })`],
		['an email address', `track('joined', { email })`],
		['a reader', `track('joined', { who: subscriber.email_address })`],
		['somebody signed in', `track('joined', { who: session?.user.email })`],
		['a short field', `track('sold', { couponId })`],
		['a value inside', `gtag('event', 'sold', { items: [{ a: couponId }] })`],
		['a value in text', 'track("sold", { from: `?coupon=${couponId}` })'],
		['a choice', `track('sold', { a: isSale ? couponId : '' })`],
		['a value from a map', `track('sold', { a: price['usedCouponId'] })`],
		['a copy', `const a = { coupon: id }; track('sold', { ...a })`],
		['another name', `const { usedCouponId: a } = price; track('sold', { a })`],
		['the window', `(window as any).gtag('event', 'sold', { coupon: id })`],
		['the server', `sendGA4Event({ events: [{ params: { coupon: id } }] })`],
		['a form', `const a = <Form trackProps={{ params: { coupon: id } }} />`],
		['a built form', `jsx(Form, { trackProps: { params: { coupon: id } } })`],
	])('would find %s', (_what, code) => {
		expect(keptValues('made-up.tsx', code)).toEqual(['made-up.tsx:1'])
	})

	it.each([
		['a price', `track('sold', { value: price.calculatedPrice })`],
		['whether there is one', `track('sold', { isSale: coupon ? 1 : 0 })`],
		['a word', `track('joined', { method: 'email' })`],
		['something else with a coupon', `save({ coupon: id })`],
	])('leaves %s alone', (_what, code) => {
		expect(keptValues('made-up.tsx', code)).toEqual([])
	})
})

describe('the event at the start of a checkout', () => {
	/** Submits the installed form around a price, and tells what Google got. */
	function checkOut(price: object, quantity: number) {
		const file = join(courseBuilder, 'commerce-next/dist/pricing/pricing.js')
		const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
			fileName: file,
			compilerOptions: {
				allowJs: true,
				module: ts.ModuleKind.CommonJS,
				target: ts.ScriptTarget.ES2022,
			},
		})
		const jsx = (type: unknown, props: unknown) => ({ type, props })
		const nothing = new Proxy({}, { get: () => () => undefined })
		const mocks: Record<string, object> = {
			'react/jsx-runtime': { jsx, jsxs: jsx },
			'./pricing-context': {
				usePricing: () => ({
					product: { id: 'product-1', name: 'Made-Up Course', type: 'cohort' },
					isTeamPurchaseActive: quantity > 1,
					quantity,
					formattedPrice: price,
					options: { cancelUrl: 'https://shop.example' },
				}),
			},
		}
		const sent: unknown[] = []
		// Somebody opened the page with a code.
		const location = new URL('https://shop.example/course?code=half-price')
		const exports: Record<string, any> = {}
		new Function('exports', 'require', 'window', outputText)(
			exports,
			(name: string) => mocks[name.replace(/\.js$/, '')] ?? nothing,
			{ gtag: (...entry: unknown[]) => sent.push(entry), location },
		)
		const form = exports.Product({ children: null })
		expect(form.type).toBe('form')
		const action = new URL(form.props.action, location).href
		form.props.onSubmit({ currentTarget: { action } })
		return sent
	}

	it('tells what is sold and for how much, without the coupon', () => {
		const price = {
			id: 'product-1',
			calculatedPrice: 500,
			usedCouponId: 'coupon-half-price',
			appliedMerchantCoupon: { id: 'merchant-coupon-1' },
		}
		expect(checkOut(price, 2)).toEqual([
			[
				'event',
				'begin_checkout',
				{
					value: 500,
					currency: 'USD',
					items: [
						{
							item_id: 'product-1',
							item_name: 'Made-Up Course',
							price: 250,
							quantity: 2,
						},
					],
				},
			],
		])
	})
})
