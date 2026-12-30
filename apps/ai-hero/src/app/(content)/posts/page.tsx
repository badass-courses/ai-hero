import * as React from 'react'
import Link from 'next/link'
import { C5SaleCta } from '@/components/c5-sale-cta'
import { C5SaleSwitch } from '@/components/c5-sale-switch'
import type { Metadata } from 'next'
import Search from '@/app/(search)/q/_components/search'
import LayoutClient from '@/components/layout-client'
import { HubLayout } from '@/components/navigation/hub-layout'
import config from '@/config'
import { env } from '@/env.mjs'
import { getCachedPostsGraph } from '@/lib/posts-graph'
import { getPublicPostIndexLinks } from '@/lib/public-content-index'

import { PostListActions } from './_components/post-list-actions'

export const revalidate = 3600
export const dynamic = 'force-static'

export const metadata: Metadata = {
	title: `AI Engineering Posts by ${config.author}`,
	description:
		'Browse every AI Hero article, tutorial, and guide on AI engineering with TypeScript.',
	openGraph: {
		images: [
			{
				url: `${env.NEXT_PUBLIC_URL}/api/og?title=${encodeURIComponent(`AI Engineering Posts by ${config.author}`)}`,
			},
		],
	},
}

export default async function PostsIndexPage() {
	const [graph, indexLinks] = await Promise.all([
		getCachedPostsGraph(),
		getPublicPostIndexLinks(),
	])
	return (
		<LayoutClient withContainer withFooter={false}>
			{/* Dense catalog page: hub sidebar starts as the collapsed icon rail
			    (expands in place) so the listing keeps its width. */}
			<HubLayout sidebarDefaultCollapsed>
				<main className="flex min-h-[calc(100vh-var(--nav-height))] flex-col lg:flex-row">
					<div className="mx-auto flex w-full flex-col">
						<Search graph={graph} />
						{indexLinks.length > 0 && (
							<section
								aria-label="All published articles and guides"
								className="border-border/60 mx-auto w-full max-w-5xl border-t px-4 py-6 sm:px-6"
							>
								<details className="group">
									<summary className="text-muted-foreground hover:text-foreground cursor-pointer text-sm font-medium select-none">
										All articles and guides ({indexLinks.length})
									</summary>
									<ul className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
										{indexLinks.map((item) => (
											<li key={item.path} className="break-words">
												<Link
													href={item.path}
													prefetch={false}
													className="text-muted-foreground hover:text-foreground underline-offset-4 hover:underline"
												>
													{item.title}
												</Link>
											</li>
										))}
									</ul>
								</details>
							</section>
						)}
						<C5SaleSwitch>
							<C5SaleCta />
						</C5SaleSwitch>
					</div>
					<React.Suspense fallback={null}>
						<PostListActions />
					</React.Suspense>
				</main>
			</HubLayout>
		</LayoutClient>
	)
}
