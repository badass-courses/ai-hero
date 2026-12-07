import { env } from '@/env.mjs'
import {
	getSandcastleDocs,
	getSandcastleDocsPage,
	getSandcastleRedirect,
	sandcastlePageMarkdown,
} from '@/lib/sandcastle-docs'

import {
	createMarkdownResponse,
	markdownNotFoundResponse,
} from '../../route-utils'

export const revalidate = 3600
export const dynamicParams = true
export const dynamic = 'force-static'

/** `/sandcastle/<page>.md`: one docs page, as "Copy page" copies it. */
export async function GET(
	request: Request,
	{ params }: { params: Promise<{ slug: string }> },
) {
	const { slug } = await params
	const found = await getSandcastleDocsPage(slug)
	if (!found) {
		const to = await getSandcastleRedirect(slug)
		return to
			? Response.redirect(new URL(`${to}.md`, request.url), 308)
			: markdownNotFoundResponse()
	}
	return createMarkdownResponse(
		sandcastlePageMarkdown(found.page, env.COURSEBUILDER_URL),
	)
}

// A failed README fetch must not fail the build: with no params the pages
// render on first request instead.
export async function generateStaticParams() {
	const docs = await getSandcastleDocs().catch(() => null)
	return [...(docs?.pages ?? []), ...(docs?.offMenu ?? [])].map((page) => ({
		slug: page.slug,
	}))
}
