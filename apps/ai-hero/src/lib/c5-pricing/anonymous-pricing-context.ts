import { AsyncLocalStorage } from 'node:async_hooks'

import { withTrustedPricingCountry } from './trusted-country'

const scope = new AsyncLocalStorage<{ readonly anonymous: true }>()

/**
 * Runs a pricing read with explicit anonymous facts (no gift cookie, no
 * early-bird cookie, explicit default country) so static/ISR and
 * `unstable_cache` fills never invoke Next's request APIs (`cookies()`,
 * `headers()`).
 */
export function withAnonymousPricingContext<T>(
	country: string,
	run: () => T,
): T {
	return withTrustedPricingCountry(country, () =>
		scope.run({ anonymous: true }, run),
	)
}

export function isAnonymousPricingContext(): boolean {
	return scope.getStore()?.anonymous === true
}
