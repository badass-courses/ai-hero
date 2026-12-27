import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const actionSource = readFileSync(
	new URL('./oauth-link-actions.ts', import.meta.url),
	'utf8',
)

describe('OAuth account link server action wiring', () => {
	it('accepts no caller-selected identity or provider', () => {
		const exported = actionSource.match(/^export .*/gm)
		expect(exported).toEqual([
			'export async function switchOAuthAccountLogin() {',
			'export async function requestOAuthAccountLink() {',
			'export async function requestGithubAccountLink() {',
		])
		expect(actionSource).not.toContain('unlinkAccount')
	})

	it('uses the session-derived request handler and fixed Discord sign-in', () => {
		expect(actionSource).toContain('createOAuthAccountLinkRequest')
		expect(actionSource).toContain("await signIn('discord'")
		expect(actionSource).toContain("redirectTo: '/discord/redirect'")
	})

	it('comes back to the profile from GitHub', () => {
		expect(actionSource).toContain(
			"await signIn('github', { redirectTo: '/profile' })",
		)
	})
})
