// Shared with Edge and browser telemetry. Keep Node-only selector code out.
const bearer = /c5comp_[0-9a-f]{40}/gi
const privatePath = /\/api\/commerce\/coupon-batches(?:[/?]|$)/
const redeemPath = /\/api\/coursebuilder\/redeem(?:[/?]|$)/
const hasBearer = /c5comp_[0-9a-f]{40}/i
const compCookieKey = /^aih-c5-comp(?:-redeem)?$/i
const hasCompCookie = /(?:^|;\s*)aih-c5-comp(?:-redeem)?\s*=/i
const privateField =
	/^(?:authorization|cookie|cookies|headers|body|data|query_string)$|(?:\.|_)body(?:\.|_|$)|\.header\./i

export function redactCompBearer(value: string) {
	return value.replace(bearer, '[c5-comp-selector]')
}

/** Do not serialize a private API body (in either direction), PAT, or cookie
 * into SDK errors or request spans. Scrub bearer text in all app-owned traces,
 * including the legacy C5 page URL and any referer that points back to it. */
export function isPrivateCouponPath(value: string, hasSelector = false) {
	return privatePath.test(value) || (hasSelector && redeemPath.test(value))
}

// Do not clone or reshape ordinary events. Scan only to determine whether a
// private event needs the redact pass, including after minting has been stopped.
export function containsCouponTelemetry(
	value: unknown,
	includeBatchPath = true,
) {
	let seen: WeakSet<object> | undefined
	function test(node: unknown): boolean {
		if (typeof node === 'string')
			return (
				hasBearer.test(node) ||
				compCookieKey.test(node) ||
				hasCompCookie.test(node) ||
				(includeBatchPath && privatePath.test(node))
			)
		if (!node || typeof node !== 'object' || node instanceof Date) return false
		if (node instanceof URL) return test(node.href)
		seen ??= new WeakSet()
		if (seen.has(node)) return false
		seen.add(node)
		if (node instanceof Error)
			return test(node.message) || test(node.stack) || test(node.cause)
		return Object.entries(node).some(([key, child]) => test(key) || test(child))
	}
	return test(value)
}

export function discardCompReplayEvent<T>(event: T): T | null {
	return containsCouponTelemetry(event, false) ? null : event
}

export function scrubCouponTelemetry<T>(value: T, privateRequest = false): T {
	if (!privateRequest && !containsCouponTelemetry(value)) return value
	const seen = new WeakMap<object, unknown>()
	function walk(node: unknown, privateRequest = false): unknown {
		if (typeof node === 'string') return redactCompBearer(node)
		if (!node || typeof node !== 'object') return node
		if (node instanceof URL) return redactCompBearer(node.href)
		if (node instanceof Date) return node
		if (seen.has(node)) return seen.get(node)
		if (node instanceof Error) {
			const redacted: Record<string, unknown> = {
				name: redactCompBearer(node.name),
			}
			seen.set(node, redacted)
			redacted.message = redactCompBearer(node.message)
			if (typeof node.stack === 'string')
				redacted.stack = redactCompBearer(node.stack)
			if (node.cause) redacted.cause = walk(node.cause, privateRequest)
			return redacted
		}
		if (Array.isArray(node)) {
			const list: unknown[] = []
			seen.set(node, list)
			for (const item of node) list.push(walk(item, privateRequest))
			return list
		}
		const proto = Object.getPrototypeOf(node)
		// The shape and not the class: Edge has an `Object` of its own.
		if (proto && Object.getPrototypeOf(proto))
			return '[non-plain telemetry value]'
		const source = Object.entries(node)
		const strip =
			privateRequest ||
			source.some(
				([key, value]) =>
					/(?:url|path|target|route|transaction|description|name)$/i.test(
						key,
					) &&
					typeof value === 'string' &&
					isPrivateCouponPath(value, true),
			)
		const out: Record<string, unknown> = Object.create(null)
		seen.set(node, out)
		for (const [key, child] of source) {
			if (compCookieKey.test(key) || (strip && privateField.test(key))) continue
			if (/^cookie$/i.test(key) && typeof child === 'string' && hasCompCookie.test(child)) {
				out[key] = redactCompBearer(child.split(';').map((part) => part.trim())
					.filter((part) => !compCookieKey.test(part.split('=', 1)[0]?.trim() ?? ''))
					.join('; '))
				continue
			}
			out[redactCompBearer(key)] = walk(child, strip)
		}
		return out
	}
	return walk(value, privateRequest) as T
}
