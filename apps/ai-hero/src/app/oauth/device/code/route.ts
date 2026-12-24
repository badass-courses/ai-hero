import { NextResponse } from 'next/server'
import { isPreviewDeployment } from '@/lib/preview-deployment.mjs'
import { db } from '@/db'
import { deviceVerifications } from '@/db/schema'
import { eq } from 'drizzle-orm'
import { generateDeviceUserCode } from '@coursebuilder/utils/device-user-code'
import { deviceCodeRetryAfter } from '@/server/device-code-limit'
import {
	mintDeviceCode,
	requestedDeviceGrant,
} from '@/server/device-token-grant'
import { LEARNER_READ_SCOPE } from '@/lib/learner-agent/identity'
import { oauthError } from '@/lib/learner-agent/oauth/metadata'
import {
	learnerSignInOpen,
	RETIREMENT_COPY,
} from '@/lib/learner-agent/retirement'
import { readLearnerAgentStage } from '@/lib/learner-agent/retirement.server'

export { postPreflight as OPTIONS } from '../../preflight'

export async function POST(request: Request) {
	if (isPreviewDeployment()) return new Response(null, { status: 404 })
	const form = await request.formData().catch(() => null)
	const grant = requestedDeviceGrant(form?.get('client_id'), form?.get('scope'))
	if (!grant)
		return oauthError('invalid_scope', 'This client cannot request that scope.')
	// Only learner sign-ins close; the admin CLI's device flow is unaffected.
	if (
		grant.scope === LEARNER_READ_SCOPE &&
		!learnerSignInOpen(await readLearnerAgentStage())
	)
		return oauthError('access_denied', RETIREMENT_COPY.signInClosed, 403)

	const deviceCode = mintDeviceCode(grant)
	if (!deviceCode)
		return oauthError(
			'server_error',
			'Device authorization is unavailable.',
			503,
		)

	const retryAfter = await deviceCodeRetryAfter(request)
	if (retryAfter !== null) {
		const response = oauthError(
			'slow_down',
			'Too many sign-in requests. Try again in a minute.',
			429,
		)
		response.headers.set('Retry-After', String(retryAfter))
		return response
	}

	const TEN_MINUTES_IN_MILLISECONDS = 60 * 10 * 1000
	const expires = new Date(Date.now() + TEN_MINUTES_IN_MILLISECONDS + 10000)
	const userCode = generateDeviceUserCode()

	await db.insert(deviceVerifications).values({
		userCode,
		deviceCode,
		createdAt: new Date(),
		expires,
	})

	const deviceVerification = await db.query.deviceVerifications.findFirst({
		where: eq(deviceVerifications.deviceCode, deviceCode),
	})

	if (!deviceVerification) {
		return NextResponse.json(
			{ error: 'Device verification not found' },
			{ status: 404 },
		)
	}

	return NextResponse.json({
		device_code: deviceVerification.deviceCode,
		user_code: deviceVerification.userCode,
		verification_uri: `${process.env.NEXT_PUBLIC_URL}/activate`,
		verification_uri_complete: `${process.env.NEXT_PUBLIC_URL}/activate?user_code=${deviceVerification.userCode}`,
		expires_in: TEN_MINUTES_IN_MILLISECONDS / 1000,
		interval: 5,
	})
}
