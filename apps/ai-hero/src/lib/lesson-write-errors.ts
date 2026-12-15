import type { z } from 'zod'

export function formatZodError(error: z.ZodError): string {
	return (
		error.issues
			.map((issue) => {
				const path = issue.path.length ? issue.path.join('.') : 'root'
				return `${path}: ${issue.message}`
			})
			.join('; ') || error.message
	)
}

export function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

export function getErrorStack(error: unknown): string | undefined {
	return error instanceof Error ? error.stack : undefined
}
