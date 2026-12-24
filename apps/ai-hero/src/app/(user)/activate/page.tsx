import * as React from 'react'
import { notFound, redirect } from 'next/navigation'
import LayoutClient from '@/components/layout-client'
import { isPreviewDeployment } from '@/lib/preview-deployment.mjs'
import {
	deviceGrantFromCode,
	mintDeviceConsent,
} from '@/server/device-token-grant'
import { findDeviceVerification } from '@/server/device-verification-lookup'
import { normalizeDeviceUserCode } from '@coursebuilder/utils/device-user-code'
import { getServerAuthSession } from '@/server/auth'

import Verify from './_components/verifiy'
import { UNKNOWN_CODE_MESSAGE } from './_components/messages'

export default async function Activate(props: {
	searchParams: Promise<{ user_code?: string | string[] }>
}) {
	if (isPreviewDeployment()) notFound()
	const searchParams = await props.searchParams
	const { session } = await getServerAuthSession()
	const userCode =
		typeof searchParams.user_code === 'string'
			? normalizeDeviceUserCode(searchParams.user_code)
			: undefined
	const unAuthedCallbackUrl = `/activate%3Fuser_code=${userCode ?? ''}`

	if (!session) {
		redirect(
			`/login?callbackUrl=${unAuthedCallbackUrl}&message=You must be logged in to activate your device.`,
		)
	}

	const verification = await findDeviceVerification(userCode)
	const grant = deviceGrantFromCode(verification?.deviceCode)
	if (
		!userCode ||
		!verification ||
		!grant ||
		verification.expires <= new Date()
	)
		redirect(`/activate/failure?message=${UNKNOWN_CODE_MESSAGE}`)

	const consent = session.user?.id
		? mintDeviceConsent(userCode, verification.deviceCode, session.user.id)
		: null
	if (!consent)
		redirect('/activate/failure?message=Start device authorization again.')

	return (
		<LayoutClient withContainer>
			<Verify
				userCode={userCode}
				consent={consent}
				clientName={grant.clientName}
				scope={grant.scope}
			/>
		</LayoutClient>
	)
}
