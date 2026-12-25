// Shared by the server, Edge and browser Sentry configs.
import type { Breadcrumb, ErrorEvent } from '@sentry/nextjs'

import {
	redactCompBearer,
	scrubCouponTelemetry,
} from './coupon-batches/telemetry'

/**
 * For `Sentry.requestDataIntegration`. When something inside Sentry crashes, its
 * report of that crash skips `beforeSend`, so the request must never join it.
 */
export const NO_REQUEST_DETAILS = {
	include: {
		cookies: false,
		data: false,
		headers: false,
		query_string: false,
		url: false,
	},
}

const KEPT_HEADERS = /^(?:host|referer|user-agent|content-type)$/i

const USER_AND_PASSWORD = /(\w:\/\/)(?:[^/?#]*|[^/:?#]*:[^/]*)@/g
const EMAIL = /[^\s@"'<>=&?/:]{1,64}(?:@|%(?:25)*40)(?:[\w-]+\.)+[a-z]{2,}/gi

// Goes word by word, so a quote mark or a bracket can't end a query early. An
// address may have no host, or have its slashes and question mark encoded.
const cleanText = (text: string) =>
	text
		.replace(/\S+/g, (word) =>
			/\/|%(?:25)*2F/i.test(word)
				? word
						.replace(USER_AND_PASSWORD, '$1')
						.replace(/(?:[?#]|%(?:25)*(?:3F|23)).*$/i, '')
				: word.replace(/[?&][^?&=]+=.*$/, ''),
		)
		.replace(EMAIL, '[email]')

// Sentry has already limited the depth of `extra` and `contexts` by now.
function cleanAll<T>(value: T, depth = 0): T {
	if (typeof value === 'string') return cleanText(value) as T
	if (!value || typeof value !== 'object' || depth > 10) return value
	if (Array.isArray(value)) {
		return value.map((child) => cleanAll(child, depth + 1)) as T
	}
	// Edge has an `Object` of its own, so compare the shape and not the class.
	const prototype = Object.getPrototypeOf(value)
	if (prototype && Object.getPrototypeOf(prototype)) return value
	return Object.fromEntries(
		Object.entries(value).map(([key, child]) => [
			key,
			cleanAll(child, depth + 1),
		]),
	) as T
}

function trim(event: ErrorEvent): ErrorEvent {
	const trimmed = { ...event }
	for (const field of [
		'message',
		'logentry',
		'tags',
		'extra',
		'contexts',
	] as const) {
		if (event[field]) {
			Object.assign(trimmed, { [field]: cleanAll(event[field]) })
		}
	}
	if (event.exception?.values) {
		trimmed.exception = {
			values: event.exception.values.map(
				(error) => error && { ...error, value: cleanAll(error.value) },
			),
		}
	}
	if (event.request) {
		const { method, url, headers } = event.request
		trimmed.request = {
			method,
			url: cleanAll(url),
			headers: cleanAll(
				Object.fromEntries(
					Object.entries(headers ?? {}).filter(([name]) =>
						KEPT_HEADERS.test(name),
					),
				),
			),
		}
	}
	return trimmed
}

/** What is left of an error that `trim` can't handle: type, message and stack. */
function bareError(event: ErrorEvent): ErrorEvent {
	const { event_id, timestamp, level, release, environment } = event
	const bare = {
		type: undefined,
		event_id,
		timestamp,
		level,
		release,
		environment,
	}
	const text = (value: unknown) =>
		typeof value === 'string' ? redactCompBearer(cleanText(value)) : undefined
	try {
		return {
			...bare,
			message: text(event.message),
			exception: {
				values: event.exception?.values?.filter(Boolean).map((error) => ({
					type: text(error.type),
					value: text(error.value),
					stacktrace: error.stacktrace,
				})),
			},
		}
	} catch {
		return { ...bare, message: 'An error that could not be cleaned' }
	}
}

/**
 * An error keeps its text without address queries, passwords or emails. Its
 * request keeps the method, the address without the query, and a few headers.
 *
 * It must not throw: Sentry would drop the error and report the throw instead.
 */
export function trimError(event: ErrorEvent): ErrorEvent {
	try {
		// The coupon pass goes first, because it looks for text that `trim` cuts.
		return trim(scrubCouponTelemetry(event))
	} catch {
		return bareError(event)
	}
}

/** Each step the browser records before an error, without address queries. */
export function dropBreadcrumbQueries(breadcrumb: Breadcrumb): Breadcrumb {
	// Console steps repeat their text as raw arguments.
	const { arguments: _, ...data } = breadcrumb.data ?? {}
	for (const key of ['url', 'from', 'to']) data[key] &&= cleanAll(data[key])
	return { ...breadcrumb, message: cleanAll(breadcrumb.message), data }
}
