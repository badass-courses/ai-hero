import Script from 'next/script'
import { env } from '@/env.mjs'
import { isProductionDeployment } from '@/lib/preview-deployment.mjs'
import { GoogleAnalytics } from '@next/third-parties/google'

/**
 * Google Analytics and Ads tags, on the production deployment only. Preview
 * builds run with NODE_ENV=production, so NODE_ENV can't tell them apart.
 */
export function GoogleTags() {
	if (!isProductionDeployment()) return null

	return (
		<>
			{env.NEXT_PUBLIC_GOOGLE_ANALYTICS && (
				<GoogleAnalytics gaId={env.NEXT_PUBLIC_GOOGLE_ANALYTICS} />
			)}
			{env.NEXT_PUBLIC_GOOGLE_ADS_ID && (
				<>
					<Script
						src={`https://www.googletagmanager.com/gtag/js?id=${env.NEXT_PUBLIC_GOOGLE_ADS_ID}`}
						strategy="afterInteractive"
					/>
					<Script id="google-ads-remarketing" strategy="afterInteractive">
						{`
							window.dataLayer = window.dataLayer || [];
							function gtag(){window.dataLayer.push(arguments);}
							gtag('js', new Date());
							gtag('config', '${env.NEXT_PUBLIC_GOOGLE_ADS_ID}');
						`}
					</Script>
				</>
			)}
		</>
	)
}
