// Shared by the server, Edge and browser Sentry configs.
import type { Breadcrumb, ErrorEvent } from '@sentry/nextjs'

const withoutQuery = (address: string) => address.split(/[?#]/, 1)[0]

const KEPT_HEADERS = /^(?:host|referer|user-agent|content-type)$/i

// Any web address inside longer text, such as "request to https://… failed".
const cutText = (text: string) =>
	text.replace(/(\w:\/\/[^\s?#"'<>]*)[?#][^\s"'<>]*/g, '$1')

// Sentry has already limited the depth of `extra` and `contexts` by now.
function cutAll<T>(value: T, depth = 0): T {
	if (typeof value === 'string') return cutText(value) as T
	if (!value || typeof value !== 'object' || depth > 10) return value
	if (Array.isArray(value)) {
		return value.map((child) => cutAll(child, depth + 1)) as T
	}
	// Edge has an `Object` of its own, so compare the shape and not the class.
	const prototype = Object.getPrototypeOf(value)
	if (prototype && Object.getPrototypeOf(prototype)) return value
	return Object.fromEntries(
		Object.entries(value).map(([key, child]) => [
			key,
			cutAll(child, depth + 1),
		]),
	) as T
}

/**
 * An error keeps its text without address queries. Its request keeps the
 * method, the address without the query, and a few headers.
 */
export function trimError(event: ErrorEvent): ErrorEvent {
	for (const error of event.exception?.values ?? []) {
		error.value = cutAll(error.value)
	}
	for (const field of ['message', 'logentry', 'extra', 'contexts'] as const) {
		if (event[field]) Object.assign(event, { [field]: cutAll(event[field]) })
	}
	if (!event.request) return event
	const { method, url, headers = {} } = event.request
	event.request = {
		method,
		url: url && withoutQuery(url),
		headers: Object.fromEntries(
			Object.entries(headers)
				.filter(([name]) => KEPT_HEADERS.test(name))
				.map(([name, value]) => [name, withoutQuery(value) ?? '']),
		),
	}
	return event
}

/** Each step the browser records before an error, without address queries. */
export function dropBreadcrumbQueries(breadcrumb: Breadcrumb): Breadcrumb {
	// Console steps repeat their text as raw arguments.
	const { arguments: _, ...data } = breadcrumb.data ?? {}
	for (const key of ['url', 'from', 'to']) {
		if (typeof data[key] === 'string') data[key] = withoutQuery(data[key])
	}
	return {
		...breadcrumb,
		message: breadcrumb.message?.replace(/\?\S+/g, ''),
		data,
	}
}
