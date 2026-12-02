type Promotion = {
	priceUsd: number
	startsAt: string
	endsAt: string
}

export const bossOffer: {
	productId: string
	courseUrl: string
	teamUrl: string
	promotion: Promotion | null
} = {
	productId: 'product-ma254',
	courseUrl: 'https://www.aihero.dev/workshops/ai-coding-crash-course',
	teamUrl: 'https://www.aihero.dev/for-your-team',
	// TODO: Once approved and reflected in checkout, set the USD seat price and
	// both ISO timestamps (with offsets). Until then, use the product price.
	promotion: null,
}

export function getBossOfferCopy(
	listPriceUsd: number | undefined,
	promotion = bossOffer.promotion,
	now = new Date(),
) {
	const active =
		promotion &&
		Number.isFinite(promotion.priceUsd) &&
		promotion.priceUsd > 0 &&
		new Date(promotion.startsAt) <= now &&
		now < new Date(promotion.endsAt)
			? promotion
			: null
	const amount = active?.priceUsd ?? listPriceUsd
	return {
		price:
			amount != null && Number.isFinite(amount) && amount > 0
				? `${new Intl.NumberFormat('en-US', {
						style: 'currency',
						currency: 'USD',
						trailingZeroDisplay: 'stripIfInteger',
					}).format(amount)} USD`
				: null,
		deadline: active
			? new Intl.DateTimeFormat('en-US', {
					dateStyle: 'long',
					timeStyle: 'short',
					timeZone: 'America/Los_Angeles',
				}).format(new Date(active.endsAt)) + ' PT'
			: null,
	}
}
