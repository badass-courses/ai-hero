// Shared with Edge and browser telemetry. Keep Node-only code out.
import type { ReadableSpan } from '@opentelemetry/sdk-trace-node'

// A key, token or person's address in a URL: `api_key=…`, `x-api-key=…`,
// `access_token=…`. A URL inside another URL writes `=` as `%3D` and `&` as `%26`.
// Short names count only in an address, so "exit code=1" stays readable.
// The name is bounded so long text with no address in it stays cheap to scan.
const ADDRESS_SECRET =
	/((?:\b[\w-]{0,30}?(?:api[_-]?key|secret|token|password|signature)|(?:^|[?&]|%3F|%26)(?:key|sig|code|email))(?:=|%3D))(?:(?!%26|%23)[^&#\s"'<>])+/gi

export function dropAddressSecrets(text: string): string {
	return text.replace(ADDRESS_SECRET, '$1[removed]')
}

/**
 * A copy of a telemetry payload with those values taken out of every string.
 * A payload with none comes back as the same object.
 */
export function dropTelemetrySecrets<T>(value: T): T {
	const copies = new WeakMap<object, unknown>()
	let changed = false

	function walk(node: unknown): unknown {
		if (typeof node === 'string') {
			const safe = dropAddressSecrets(node)
			if (safe !== node) changed = true
			return safe
		}
		if (!node || typeof node !== 'object') return node
		if (copies.has(node)) return copies.get(node)
		if (Array.isArray(node)) {
			const copy: unknown[] = []
			copies.set(node, copy)
			for (const child of node) copy.push(walk(child))
			return copy
		}
		const prototype = Object.getPrototypeOf(node)
		if (prototype !== Object.prototype && prototype !== null) return node
		const copy: Record<string, unknown> = {}
		copies.set(node, copy)
		for (const [key, child] of Object.entries(node)) copy[key] = walk(child)
		return copy
	}

	const copy = walk(value)
	return changed ? (copy as T) : value
}

const SPAN_TEXT = ['name', 'attributes', 'events', 'links', 'status'] as const

/** The same for finished spans, whose fields can't be written to. */
export function dropSpanSecrets(spans: ReadableSpan[]): ReadableSpan[] {
	return spans.map((span) => {
		const safe = new Map<PropertyKey, unknown>()
		for (const field of SPAN_TEXT) {
			const value = dropTelemetrySecrets(span[field])
			if (value !== span[field]) safe.set(field, value)
		}
		if (safe.size === 0) return span
		return new Proxy(span, {
			get(target, property) {
				if (safe.has(property)) return safe.get(property)
				const value = Reflect.get(target, property, target)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
	})
}
