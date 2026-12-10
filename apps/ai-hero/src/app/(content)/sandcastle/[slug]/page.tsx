import type { Metadata } from 'next'
import { sandcastleDescription, sandcastleTitle } from '@/lib/sandcastle-meta'
import { notFound, permanentRedirect } from 'next/navigation'
import {
	getSandcastleDocs,
	getSandcastleDocsPage,
	getSandcastleRedirect,
} from '@/lib/sandcastle-docs'
import { sandcastleBreadcrumbs } from '@/lib/sandcastle-breadcrumbs'
import { BreadcrumbStructuredData } from '@/lib/structured-data'

import { DocsArticle } from '../_components/docs-article'
import { SandcastleShell } from '../_components/docs-shell'

export const revalidate = 3600

type Props = {
	params: Promise<{ slug: string }>
}

// A failed README fetch must not fail the build: with no params the pages
// render on first request instead.
export async function generateStaticParams() {
	const docs = await getSandcastleDocs().catch(() => null)
	return [...(docs?.pages ?? []), ...(docs?.offMenu ?? [])].map((page) => ({
		slug: page.slug,
	}))
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const found = await getSandcastleDocsPage((await params).slug)
	if (!found) return {}
	const { page, docs } = found
	const title = sandcastleTitle(page.title)
	const description = sandcastleDescription(page.description, docs.lead)
	return {
		title,
		description,
		alternates: { canonical: page.href },
		openGraph: {
			title,
			description,
			url: page.href,
			siteName: 'AI Hero',
			type: 'article',
		},
	}
}

export default async function SandcastleDocsPage({ params }: Props) {
	const { slug } = await params
	const found = await getSandcastleDocsPage(slug)
	if (!found) {
		// A page that left docs/guide: urls.json names its new home. The
		// browser keeps the reader's #anchor across the redirect.
		const to = await getSandcastleRedirect(slug)
		if (to) permanentRedirect(to)
		notFound()
	}
	const { docs, page, previous, next } = found

	return (
		<SandcastleShell docs={docs} current={page.slug}>
			<BreadcrumbStructuredData items={sandcastleBreadcrumbs(page)} />
			<DocsArticle page={page} previous={previous} next={next} />
		</SandcastleShell>
	)
}
