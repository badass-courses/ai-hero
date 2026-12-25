// This file configures the initialization of Sentry for edge features (middleware, edge routes, and so on).
// The config you add here will be used whenever one of the edge features is loaded.
// Note that this config is unrelated to the Vercel Edge Runtime and is also required when running locally.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from '@sentry/nextjs'
import { scrubCouponTelemetry } from './src/lib/coupon-batches/telemetry'
import { NO_REQUEST_DETAILS, trimError } from './src/lib/sentry-send-less'

Sentry.init({
	dsn: 'https://936f0f7cc2484582b9a4ed2b8381248d@o1184810.ingest.sentry.io/6763299',

	// Edge holds an error until a trace ends, and there are none. A route here that
	// reports an error has to call `Sentry.flush()` before it answers.
	tracesSampleRate: 0,
	// The sampler has the last word, whatever a request asks for.
	tracesSampler: () => 0,
	maxBreadcrumbs: 0,
	beforeSend: trimError,
	beforeSendTransaction: (event) => scrubCouponTelemetry(event),
	integrations: [Sentry.requestDataIntegration(NO_REQUEST_DETAILS)],

	// Setting this option to true will print useful information to the console while you're setting up Sentry.
	debug: false,
})
