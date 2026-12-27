import { createHash } from 'node:crypto'

/** Log-safe stand-in for an email. Never log the address itself. */
export const emailLogHash = (email: string) =>
	createHash('sha256')
		.update(email.trim().toLowerCase(), 'utf8')
		.digest('hex')
		.slice(0, 12)
