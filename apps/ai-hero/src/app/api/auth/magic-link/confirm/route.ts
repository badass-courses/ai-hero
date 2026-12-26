import { env } from '@/env.mjs'
import { previewDeploymentOrigin } from '@/lib/preview-deployment.mjs'
import { signInTries } from '@/lib/sign-in-tries'
import { POST as authPOST } from '@/server/auth'
import { createMagicLinkConfirmHandler } from '@/server/magic-link-confirmation'
import { withSkill } from '@/server/with-skill'

export const POST = withSkill(
	createMagicLinkConfirmHandler(authPOST, {
		secret: env.NEXTAUTH_SECRET ?? '',
		siteUrl: previewDeploymentOrigin() ?? env.NEXT_PUBLIC_URL,
		tries: signInTries,
	}),
)
