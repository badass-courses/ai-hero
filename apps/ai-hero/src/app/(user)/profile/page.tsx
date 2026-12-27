import { notFound, redirect } from 'next/navigation'
import LayoutClient from '@/components/layout-client'
import { db } from '@/db'
import { users } from '@/db/schema'
import { getLibraryEntries } from '@/lib/library-query'
import { githubLinkMessage } from '@/lib/oauth-link-result'
import { getProviders, getServerAuthSession } from '@/server/auth'
import { eq } from 'drizzle-orm'

import EditProfileForm from './_components/edit-profile-form'
import { LibrarySection } from './_components/library-section'

export default async function ProfilePage({
	searchParams,
}: {
	searchParams: Promise<{ github?: string | string[] }>
}) {
	const { session, ability } = await getServerAuthSession()
	const providers = getProviders()
	const githubMessage = githubLinkMessage((await searchParams).github)

	// Back from GitHub, but the session ended on the way.
	if (githubMessage && !session?.user) redirect('/login?callbackUrl=/profile')

	if (!ability.can('read', 'User', session?.user?.id)) {
		redirect('/')
	}

	if (!session) {
		return redirect('/')
	}

	if (!session.user) {
		notFound()
	}

	const user = await db.query.users.findFirst({
		where: eq(users.id, session.user.id),
		with: {
			accounts: true,
		},
	})

	if (!user) {
		notFound()
	}

	const githubProvider = providers?.github
	const githubConnected = Boolean(
		user.accounts.find((account: any) => account.provider === 'github'),
	)
	const discordProvider = providers?.discord
	const discordConnected = Boolean(
		user.accounts.find((account: any) => account.provider === 'discord'),
	)
	const libraryEntries = await getLibraryEntries(session.user.id)

	if (ability.can('read', 'User', session?.user?.id)) {
		return (
			<LayoutClient withContainer>
				<div className="max-w-(--breakpoint-lg) mx-auto flex min-h-[calc(100vh-var(--nav-height))] w-full flex-col items-start gap-8 px-5 py-20 sm:gap-10 sm:py-16 md:flex-row lg:gap-16">
					<header className="w-full md:max-w-[230px]">
						<h1 className="text-center text-xl font-bold md:text-left">
							Your Profile
						</h1>
					</header>
					<main className="flex w-full flex-col space-y-10 md:max-w-xl">
						<LibrarySection entries={libraryEntries} />
						<EditProfileForm
							user={session.user}
							githubConnected={githubConnected}
							githubProvider={githubProvider}
							githubMessage={githubMessage}
							discordConnected={discordConnected}
							discordProvider={discordProvider}
						/>
					</main>
				</div>
			</LayoutClient>
		)
	}

	redirect('/')
}
