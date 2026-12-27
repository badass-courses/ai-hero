import { emailListProvider } from '@/coursebuilder/email-list-provider'
import { emailProvider } from '@/coursebuilder/email-provider'
import { openaiProvider } from '@/coursebuilder/openai-provider'
import { stripeProvider } from '@/coursebuilder/stripe-provider'
import { transcriptProvider } from '@/coursebuilder/transcript-provider'
import { courseBuilderAdapter, db, rawCourseBuilderAdapter } from '@/db'
import { env } from '@/env.mjs'
import { previewDeploymentOrigin } from '@/lib/preview-deployment.mjs'
import { inngest } from '@/inngest/inngest.server'
import { createUserWithPersonalOrg } from '@/lib/find-or-create-user'
import { newCouponId } from '@/lib/coupon-id'
import { couponTryRefused } from '@/lib/coupon-tries'
import { answerHeldTeamSeat } from '@/lib/held-team-seat'
import { isOurAddress, OUR_ADDRESS_REASON } from '@/lib/login-email'
import { withPrivateCompClaim } from '@/lib/coupon-batches/free-claim-request'
import {
	cloneAdapter,
	paidCouponPricingView,
} from '@/lib/paid-coupon-pricing-view'
import { authOptions, getServerAuthSession } from '@/server/auth'
import { NextRequest } from 'next/server'

import { userSchema } from '@coursebuilder/core/schemas'
import NextCourseBuilder, {
	type NextCourseBuilderConfig,
} from '@coursebuilder/next'

// @coursebuilder/next also reads the raw variable to normalize request URLs.
const previewOrigin = previewDeploymentOrigin()
if (previewOrigin) process.env.COURSEBUILDER_URL = previewOrigin

const redeemFullPriceCoupon = answerHeldTeamSeat(db, (input) =>
	rawCourseBuilderAdapter.redeemFullPriceCoupon(input),
)

/**
 * What a visitor may do through Course Builder's HTTP routes, on top of the
 * adapter. Fulfillment and the app's own claims use the adapter directly.
 */
const visitorActions = {
	createUser: createUserWithPersonalOrg,
	redeemFullPriceCoupon: async (
		input: Parameters<typeof rawCourseBuilderAdapter.redeemFullPriceCoupon>[0],
	) => {
		// A claim makes an account and sends it a login link.
		if (isOurAddress(input.email))
			return {
				purchase: null,
				redeemingForCurrentUser: false,
				error: { message: OUR_ADDRESS_REASON },
			}
		const refused = await couponTryRefused(input.couponId)
		return redeemFullPriceCoupon(
			// An id no row has, so the answer is the one for an unknown code.
			refused ? { ...input, couponId: newCouponId() } : input,
		)
	},
}

export const courseBuilderConfig = {
	baseUrl: env.COURSEBUILDER_URL,
	// Course Builder's handlers mint users (newsletter subscribe) through this
	// adapter, so its createUser provisions the personal organization.
	adapter: Object.assign(
		cloneAdapter(rawCourseBuilderAdapter),
		visitorActions,
	),
	inngest,
	providers: [
		transcriptProvider,
		emailListProvider,
		openaiProvider,
		// Core can call its own mail transport, bypassing the app's provider callback.
		...(previewOrigin ? [] : [emailProvider]),
		stripeProvider,
	],
	basePath: '/api/coursebuilder',
	getCurrentUser: async () => {
		const { session } = await getServerAuthSession()
		if (!session?.user) return null

		return userSchema.parse(session.user)
	},
	callbacks: {
		session: async (req) => {
			// TODO: there's nothing on the "session" but we can add whatever we want here
			return { ...req, example: 'just an example' }
		},
	},
	authConfig: authOptions,
} satisfies NextCourseBuilderConfig

export const {
	handlers: { POST: post, GET: get },
	coursebuilder,
} = NextCourseBuilder(courseBuilderConfig)

export type CourseBuilderRouteContext = {
	params: Promise<{ nextCourseBuilder: string[] }>
}
type CourseBuilderRouteHandler = (
	request: NextRequest,
	context?: CourseBuilderRouteContext,
) => Promise<Response>

function withPrivateClaimBoundary(handler: unknown): CourseBuilderRouteHandler {
	// The dependency's declaration omits context. Forward the Next argument
	// regardless, including for unchanged Stripe requests.
	return (request, context) => withPrivateCompClaim(request, (safe) =>
		(handler as CourseBuilderRouteHandler)(
			safe === request ? request : new NextRequest(safe),
			context,
		),
	)
}

export const GET = withPrivateClaimBoundary(get)
export const POST = withPrivateClaimBoundary(post)

// Separate HTTP pricing handlers; purchase/webhook writes retain the raw adapter.
export const { handlers: commercePricingHandlers } = NextCourseBuilder({
	...courseBuilderConfig,
	adapter: Object.assign(
		paidCouponPricingView(courseBuilderAdapter),
		visitorActions,
	),
})
