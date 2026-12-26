import { env } from '@/env.mjs'
import { previewDeploymentOrigin } from '@/lib/preview-deployment.mjs'
import { signInTries } from '@/lib/sign-in-tries'
import { auth, GET as authGET, POST as authPOST } from '@/server/auth'
import {
	createMagicLinkGetHandler,
	createMagicLinkPostHandler,
} from '@/server/magic-link-confirmation'
import { withSkill } from '@/server/with-skill'

export const GET = withSkill(
	createMagicLinkGetHandler(authGET, {
		secret: env.NEXTAUTH_SECRET ?? '',
		siteUrl: previewDeploymentOrigin() ?? env.NEXT_PUBLIC_URL,
		signedInEmail: async () => (await auth())?.user?.email,
	}),
)
export const POST = withSkill(
	createMagicLinkPostHandler(authPOST, {
		secret: env.NEXTAUTH_SECRET ?? '',
		siteUrl: previewDeploymentOrigin() ?? env.NEXT_PUBLIC_URL,
		tries: signInTries,
	}),
)
