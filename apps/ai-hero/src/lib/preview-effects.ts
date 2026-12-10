import { isPreviewDeployment } from './preview-deployment.mjs'

type PreviewEffect =
	| 'checkout'
	| 'Stripe webhook'
	| 'Kit'
	| 'Discord writes'
	| 'Slack posts'
	| 'Typesense writes'
	| 'Mux uploads'
	| 'Uploadthing uploads'
	| 'AWS bucket writes'
	| 'Inngest functions'
	| 'email'
	| 'team invitations'
	| 'purchase transfers'

/** Pass only a fixed operation label, never request data or credentials. */
export function skipPreviewEffect(effect: PreviewEffect): boolean {
	if (!isPreviewDeployment()) return false
	console.info(`preview: skipped ${effect}`)
	return true
}

/** Use where a caller requires a real provider ID or delivery receipt. */
export function requireLiveEffect(effect: PreviewEffect): void {
	if (skipPreviewEffect(effect)) throw new Error('Unavailable on preview')
}

export function withoutPreviewWrites<Args extends unknown[], Result>(
	effect: PreviewEffect,
	handler: (...args: Args) => Result,
) {
	return (...args: Args) => {
		if (skipPreviewEffect(effect)) return new Response(null, { status: 404 })
		return handler(...args)
	}
}
