import { headers } from 'next/headers'
import LayoutClient from '@/components/layout-client'
import { Login } from '@/components/login'
import { getProviders } from '@/server/auth'
import { isPreviewDeployment } from '@/lib/preview-deployment.mjs'
import { readLoginCsrfToken } from './actions'

export const dynamic = 'force-dynamic'

export default async function LoginPage() {
	await headers()

	const providers = getProviders()
	const previewCsrf = isPreviewDeployment()
		? { initialToken: await readLoginCsrfToken() }
		: undefined

	return (
		<LayoutClient withContainer>
			<Login
				className="!min-h-[calc(100dvh-var(--nav-height))]"
				providers={providers}
				previewCsrf={previewCsrf}
				title={`Log in to AI Hero`}
				subtitle={`Use email to create an account. GitHub and Discord only sign in to accounts already linked.`}
			/>
		</LayoutClient>
	)
}
