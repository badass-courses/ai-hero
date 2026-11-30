import { renderToStaticMarkup } from 'react-dom/server'
import { PrivateCompOffer } from './private-comp-offer'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

it('does not render a native claim form or email before hydration', () => {
	const html = renderToStaticMarkup(
		<PrivateCompOffer
			productId="product-s00zs"
			path="/cohorts/c5-fixture"
			email="claimant@example.test"
		/>,
	)
	expect(html).toContain('Complimentary enrollment')
	expect(html).not.toContain('<form')
	expect(html).not.toContain('claimant@example.test')
})
