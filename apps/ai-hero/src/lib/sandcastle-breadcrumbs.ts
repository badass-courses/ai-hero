import { SANDCASTLE_DOCS_PATH } from '@/lib/sandcastle-docs'

/**
 * Breadcrumb trail for a Sandcastle docs page: Home > Sandcastle docs > page.
 * The docs pages are about a third of the sitemap and carried no BreadcrumbList
 * JSON-LD, unlike the dictionary and skills pages.
 */
export function sandcastleBreadcrumbs(page: { title: string; href: string }) {
	return [
		{ name: 'Home', path: '/' },
		{ name: 'Sandcastle docs', path: SANDCASTLE_DOCS_PATH },
		{ name: page.title, path: page.href },
	]
}
