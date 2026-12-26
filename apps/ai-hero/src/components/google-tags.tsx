import { Suspense } from 'react'
import { GoogleAds } from '@/components/google-ads'
import { GoogleAnalyticsTag } from '@/components/google-analytics-tag'
import { env } from '@/env.mjs'
import { isProductionDeployment } from '@/lib/preview-deployment.mjs'

/**
 * Google Analytics and Ads tags, on the production deployment only. Preview
 * builds run with NODE_ENV=production, so NODE_ENV can't tell them apart.
 */
export function GoogleTags() {
	if (!isProductionDeployment()) return null

	return (
		<>
			{env.NEXT_PUBLIC_GOOGLE_ANALYTICS && (
				<Suspense fallback={null}>
					<GoogleAnalyticsTag id={env.NEXT_PUBLIC_GOOGLE_ANALYTICS} />
				</Suspense>
			)}
			{env.NEXT_PUBLIC_GOOGLE_ADS_ID && (
				<Suspense fallback={null}>
					<GoogleAds id={env.NEXT_PUBLIC_GOOGLE_ADS_ID} />
				</Suspense>
			)}
		</>
	)
}
