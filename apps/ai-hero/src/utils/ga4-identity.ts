/**
 * GA4 browser identity: which client and which session a purchase belongs to.
 *
 * Both values reach the purchase through one string, `ga_client_id` in the
 * `ft_attr` cookie. Course Builder copies that key into Stripe metadata and
 * `purchase.fields.attribution.ga.clientId`, and strips any key it doesn't
 * know, so a separate session key would never arrive.
 */
export interface GA4Identity {
	clientId: string
	sessionId?: string
}

/** `_ga` is `GA1.1.<random>.<timestamp>`; the client id is the last two parts. */
export function parseGA4ClientId(
	value: string | null | undefined,
): string | undefined {
	return value?.match(/^(?:GA\d+\.[\d-]+\.)?(\d+\.\d+)$/)?.[1]
}

/** Measurement id `G-ABC123` keeps its session in the `_ga_ABC123` cookie. */
export function ga4SessionCookieName(
	measurementId: string | undefined,
): string | undefined {
	const suffix = measurementId?.trim().match(/^G-([A-Z\d]+)$/i)?.[1]
	return suffix ? `_ga_${suffix}` : undefined
}

/**
 * Read the session id from a GA4 session cookie. Google has shipped two
 * formats: `GS1.1.<session>.<count>...` and `GS2.1.s<session>$o<count>$g1...`.
 */
export function parseGA4SessionId(
	value: string | null | undefined,
): string | undefined {
	return value?.match(/^GS\d+\.[\d-]+\.s?(\d+)(?=[.$]|$)/)?.[1]
}

/**
 * `S.<session>.<client id>`, or the bare client id with no session. The client
 * id stays in parts 3 and 4, where the parser before this one looked for it, so
 * a rollback still reads these cookies.
 */
export function encodeGA4Identity({
	clientId,
	sessionId,
}: GA4Identity): string {
	return sessionId ? `S.${sessionId}.${clientId}` : clientId
}

/** Inverse of `encodeGA4Identity`; also reads bare client ids and raw `_ga`. */
export function decodeGA4Identity(
	value: string | null | undefined,
): GA4Identity | undefined {
	const withSession = value?.match(/^S\.(\d+)\.(\d+\.\d+)$/)
	if (withSession) {
		return { clientId: withSession[2]!, sessionId: withSession[1]! }
	}
	const clientId = parseGA4ClientId(value)
	return clientId ? { clientId } : undefined
}
