import { z } from 'zod'

import { userSchema } from '@coursebuilder/core/schemas'

/**
 * The session user, with email as a plain string. Core's userSchema demands
 * a valid-looking email, and about 200 stored accounts (double dots, spaces,
 * older OAuth emails) fail it. Parsing with it threw on every tRPC call for
 * those learners, so a signed-in session broke the whole site for them.
 * The account is already authenticated; its email format is not ours to
 * enforce here.
 *
 * It has only the fields the session callback answers with, so reading any
 * other one is a type error.
 */
const roleDates = { createdAt: true, updatedAt: true, deletedAt: true } as const
const { roles, organizationRoles } = userSchema.shape

export const sessionUserSchema = userSchema
	.omit({ emailVerified: true, createdAt: true, memberships: true })
	.extend({
		email: z.string().max(255),
		roles: z
			.array(roles.removeDefault().unwrap().element.omit(roleDates))
			.optional()
			.default([]),
		organizationRoles: z
			.array(organizationRoles.removeDefault().unwrap().element.omit(roleDates))
			.optional()
			.default([]),
	})

const strictEmail = z.string().max(255).email()

export type SessionUserParse = {
	user: z.infer<typeof sessionUserSchema> | null | undefined
	/** True when the stored email fails the strict email check. */
	invalidEmail: boolean
}

export function parseSessionUser(input: unknown): SessionUserParse {
	const user = sessionUserSchema.optional().nullable().parse(input)
	const invalidEmail =
		Boolean(user) && !strictEmail.safeParse(user?.email).success
	return { user, invalidEmail }
}
