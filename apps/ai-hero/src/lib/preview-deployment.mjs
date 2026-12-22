/**
 * Vercel's deployment class, not NODE_ENV (preview builds are production builds).
 * @param {Record<string, string | undefined>} env
 */
export function isPreviewDeployment(env = process.env) {
	return env.VERCEL_ENV === 'preview'
}

/**
 * The live deployment only: false on previews, local builds and CI.
 * @param {Record<string, string | undefined>} env
 */
export function isProductionDeployment(env = process.env) {
	return env.VERCEL_ENV === 'production'
}

/**
 * Only Vercel's deployment hostname may supply the preview origin.
 * @param {Record<string, string | undefined>} env
 */
export function previewDeploymentOrigin(env = process.env) {
	if (!isPreviewDeployment(env)) return undefined
	const host = env.VERCEL_URL
	if (!host || !/^[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(host)) {
		throw new Error('Vercel Preview requires a valid VERCEL_URL hostname')
	}
	return `https://${host}`
}
