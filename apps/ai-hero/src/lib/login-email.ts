/**
 * Plain, permissive shape check for a login email: one `@`, no spaces, and a
 * dot inside the domain with text on both sides. It only catches typos that
 * Postmark rejects with ErrorCode 300 (`a@b`, `name@gmailcom`), not
 * deliverability.
 */
export const INVALID_LOGIN_EMAIL_MESSAGE =
	"That email address doesn't look right. Please check it and try again."

export const INVALID_LOGIN_EMAIL_REDIRECT = '/error?error=EmailSignin'

export function isPlausibleLoginEmail(value: unknown): boolean {
	if (typeof value !== 'string') return false
	const email = value.trim()
	if (/\s/.test(email)) return false
	const parts = email.split('@')
	if (parts.length !== 2) return false
	const [local, domain] = parts as [string, string]
	if (!local) return false
	return /^[^.]+(\.[^.]+)+$/.test(domain)
}

export const OUR_ADDRESS_MESSAGE = "That's our address. Please use your own."

/** The `error` a refused claim answers with. The claim dialog knows it too. */
export const OUR_ADDRESS_REASON = 'our-address'

export const OUR_ADDRESS_REDIRECT = '/error?error=OurAddress'

const OUR_DOMAIN = 'aihero.dev'

/**
 * Whether mail for this address comes to us. Exactly our domain: not a
 * subdomain, and not a longer name that starts with it. What a mail server
 * would read past counts as ours too: capitals, spaces, full-width or invisible
 * characters, and a name or brackets around the address.
 */
export function isOurAddress(value: unknown): boolean {
	if (typeof value !== 'string') return false
	const email = value
		.normalize('NFKC')
		.replace(/\p{Default_Ignorable_Code_Point}/gu, '')
		.replaceAll('\u3002', '.')
		.toLowerCase()
	const at = email.lastIndexOf('@')
	if (at < 0) return false
	return email
		.slice(at + 1)
		.split(/[^\p{L}\p{N}._-]+/u)
		.some((part) => part.replace(/\.$/, '') === OUR_DOMAIN)
}

type SignInInput = {
	user?: { email?: string | null }
	account?: { providerAccountId?: string } | null
	email?: { verificationRequest?: boolean }
}

/**
 * Wraps the Auth.js `signIn` callback so a magic-link request for a malformed
 * address redirects to the `EmailSignin` error view instead of reaching
 * Postmark, where the failure would surface as `Configuration`. One for our own
 * domain is refused here too. Auth.js asks before it makes an account or sends.
 */
export function withLoginEmailGuard<I>(
	next: (input: I) => Promise<boolean | string> | boolean | string,
) {
	return async (input: I & SignInInput): Promise<boolean | string> => {
		if (input?.email?.verificationRequest) {
			// For a login link, the account id is the address the mail goes to.
			if (isOurAddress(input.account?.providerAccountId ?? input.user?.email))
				return OUR_ADDRESS_REDIRECT
			if (!isPlausibleLoginEmail(input.user?.email))
				return INVALID_LOGIN_EMAIL_REDIRECT
		}
		return next(input)
	}
}
