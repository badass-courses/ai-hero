'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { courseBuilderAdapter, db } from '@/db'
import { accounts } from '@/db/schema'
import {
	clearLegacyOAuthLinkCookies,
	writeOAuthLinkIntentCookie,
	type ConnectableOAuthProvider,
} from '@/lib/oauth-link-cookie'
import { oauthLinkResultPath } from '@/lib/oauth-link-result'
import { oauthLinkIntentService } from '@/server/oauth-link-intent-drizzle'
import { createAuthenticatedOAuthLinkSessionResolver } from '@/server/oauth-link-session'
import { and, eq } from 'drizzle-orm'

import {
	createOAuthAccountLinkRequest,
	createOAuthAccountSwitchLogin,
} from './oauth-link-action'
import { signIn, signOut } from '@/server/auth'

const getSessionAndUser =
	courseBuilderAdapter.getSessionAndUser?.bind(courseBuilderAdapter)
if (!getSessionAndUser) {
	throw new Error('OAuth linking requires database sessions')
}

const getAuthenticatedSession = createAuthenticatedOAuthLinkSessionResolver({
	getCookieStore: cookies,
	getSessionAndUser,
})

const switchLogin = createOAuthAccountSwitchLogin({ signOut })

const linkRequest = (provider: ConnectableOAuthProvider) =>
	createOAuthAccountLinkRequest({
		provider,
		getAuthenticatedSession,
		findAccount: ({ userId, provider }) =>
			db.query.accounts.findFirst({
				where: and(
					eq(accounts.userId, userId),
					eq(accounts.provider, provider),
				),
			}),
		issueIntent: (input) => oauthLinkIntentService.issue(input),
		writeIntentCookie: async (input) => {
			const cookieStore = await cookies()
			clearLegacyOAuthLinkCookies(cookieStore)
			writeOAuthLinkIntentCookie(cookieStore, input)
		},
	})
const requestDiscordLink = linkRequest('discord')
const requestGithubLink = linkRequest('github')

/**
 * Clears the current session before the customer chooses the AI Hero login
 * that already owns the Discord account.
 */
export async function switchOAuthAccountLogin() {
	await switchLogin()
}

/**
 * Starts a Discord link from a fresh database session. The action accepts no
 * provider or user identity from the browser.
 */
export async function requestOAuthAccountLink() {
	const result = await requestDiscordLink()
	if (result.status === 'unauthenticated') {
		redirect('/login?callbackUrl=/discord')
	}
	if (result.status === 'linked') redirect('/discord/redirect')
	if (result.status === 'denied') redirect('/discord?link=denied')

	await signIn('discord', { redirectTo: '/discord/redirect' })
	redirect('/discord?link=denied')
}

/** The same for GitHub, which is connected on the profile. */
export async function requestGithubAccountLink() {
	const denied = oauthLinkResultPath('github', 'denied')
	const result = await requestGithubLink()
	if (result.status === 'unauthenticated') {
		redirect('/login?callbackUrl=/profile')
	}
	if (result.status === 'linked') redirect('/profile')
	if (result.status === 'denied') redirect(denied)

	await signIn('github', { redirectTo: '/profile' })
	redirect(denied)
}
