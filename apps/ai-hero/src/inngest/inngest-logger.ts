import { format } from 'node:util'

import { maskAddresses } from '@/server/mask-addresses'

const write =
	(level: 'info' | 'warn' | 'error' | 'debug') =>
	(...args: unknown[]) =>
		console[level](maskAddresses(format(...args)))

/**
 * Inngest's own logger, with email addresses masked. It writes what a job hands
 * to `logger`, and the error of every job that fails. `format` is what `console`
 * uses, so the lines read as they did.
 */
export const inngestLogger = {
	info: write('info'),
	warn: write('warn'),
	error: write('error'),
	debug: write('debug'),
}
