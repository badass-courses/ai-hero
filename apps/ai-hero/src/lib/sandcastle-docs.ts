import { posix } from 'node:path'
import { cache } from 'react'
import { fetchGithubMarkdownFile } from '@/lib/github-markdown'
import { mapWithConcurrency } from '@/lib/github-source-resilience'
import { metaDescription } from '@/lib/meta-description'
import { slugifyHeading } from '@/utils/extract-markdown-headings'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

/**
 * Sandcastle's docs live in its repo, and /sandcastle renders them, so the
 * repo stays the only place they are written. `docs/guide/toc.json` lists the
 * pages (`docs/guide/<slug>.md`) and groups them for the sidebar. The landing
 * page's facts (the lead, the three steps, the provider table, the example)
 * come out of the same pages, so it cannot drift from the docs either.
 *
 * Fetched from the raw host on ISR. A push to the docs revalidates at once
 * through the github-source webhook; the hourly ISR window is the backstop.
 */
export const SANDCASTLE_OWNER = 'mattpocock'
export const SANDCASTLE_REPO = 'sandcastle'
const SANDCASTLE_REF = 'main'
const SANDCASTLE_README = 'README.md'
export const SANDCASTLE_GUIDE_DIR = 'docs/guide'
const SANDCASTLE_TOC = `${SANDCASTLE_GUIDE_DIR}/toc.json`
/**
 * Every published URL, with a redirect for each page that left and an alias
 * for each anchor that left.
 */
const SANDCASTLE_URLS = `${SANDCASTLE_GUIDE_DIR}/urls.json`

export const SANDCASTLE_DOCS_REVALIDATE_SECONDS = 3600
export const SANDCASTLE_DOCS_CACHE_TAG = 'sandcastle-docs'
export const SANDCASTLE_DOCS_PATH = '/sandcastle'
/** `owner/repo`, as GitHub names it in a push payload. */
export const SANDCASTLE_REPOSITORY = `${SANDCASTLE_OWNER}/${SANDCASTLE_REPO}`
export const SANDCASTLE_REPO_URL = `https://github.com/${SANDCASTLE_REPOSITORY}`
const SANDCASTLE_GUIDE_URL = `${SANDCASTLE_REPO_URL}/tree/${SANDCASTLE_REF}/${SANDCASTLE_GUIDE_DIR}`
export const SANDCASTLE_PACKAGE = '@ai-hero/sandcastle'



/** The sidebar group the start page sits in, above toc.json's groups. */
const START_GROUP = 'Start here'
/**
 * The eyebrow of a page in toc.json's `offMenu`: the generated agent ×
 * sandbox pages, which are Guides.
 */
const OFF_MENU_GROUP = 'Guides'
/** An anchor `urls.json` may alias: what a heading slug is made of. */
const ALIAS_ANCHOR = /^[\p{L}\p{N}_-]+$/u
/** The README section the landing page closes on. */
const LICENSE_SECTION = 'license'

export type SandcastleDocsPage = {
	title: string
	slug: string
	href: string
	group: string
	/** The section's opening paragraph as plain text, for meta and the index. */
	description: string
	/** Page body as MDX source, links rewritten. */
	body: string
	/** The same body as plain markdown, for the page's `.md` twin. */
	markdown: string
	/** The file on GitHub the page is written in, for "Edit this page". */
	sourceUrl: string
	/**
	 * Old anchors that land on this page but moved to another one: anchor ->
	 * site href. The browser never sends the anchor, so the page follows them.
	 */
	aliases: Record<string, string>
}

/**
 * `docs/guide/toc.json`: the page a new reader opens first, then the sidebar's
 * groups, each a title and its pages by slug (`docs/guide/<slug>.md`), then
 * `offMenu`: pages that render, reached by search and links, but stay out of
 * the sidebar and the pager.
 */
export type SandcastleToc = {
	start: string
	groups: { title: string; pages: string[] }[]
	offMenu?: string[]
}

/**
 * `docs/guide/urls.json`'s moves. `redirects`: a page that left -> the page
 * that took it over. `aliases`: an anchor that left (`page#anchor`) -> its new
 * home (`page#anchor`, or `page` when it has none). The repo's check keeps
 * every target published.
 */
export type SandcastleUrlMoves = {
	redirects: Record<string, string>
	aliases: Record<string, string>
}

export type SandcastleProvider = {
	name: string
	importPath: string
	type: string
}

export type SandcastleDocs = {
	/** Pages in sidebar order: the start page, then toc.json's groups. */
	pages: SandcastleDocsPage[]
	/** toc.json's `offMenu` pages: rendered, but in no sidebar group or pager. */
	offMenu: SandcastleDocsPage[]
	/** toc.json's start page, which the sidebar puts first. */
	start: SandcastleDocsPage | null
	groups: { title: string; pages: SandcastleDocsPage[] }[]
	/** The start page's opening sentence. */
	lead: string
	/** The intro's numbered list, as inline markdown. */
	steps: string[]
	providers: SandcastleProvider[]
	/** The start page's first TypeScript block, folds as `!collapse`. */
	example: string | null
	/** The README's License section, as text. */
	license: string | null
	/** urls.json's page redirects: old slug -> new slug. */
	redirects: Record<string, string>
}

type MdNode = {
	type: string
	depth?: number
	url?: string
	value?: string
	lang?: string | null
	ordered?: boolean | null
	children?: MdNode[]
	position?: { start: { offset?: number }; end: { offset?: number } }
}

/** `mdx`: an escape only the MDX compile needs, left out of plain markdown. */
type Edit = { start: number; end: number; text: string; mdx?: boolean }

const parser = unified().use(remarkParse).use(remarkGfm)

function plainText(node: MdNode): string {
	if (node.value !== undefined) return node.value
	return (node.children ?? []).map(plainText).join('')
}

/**
 * The anchor GitHub gives a markdown heading, which is what the docs' own
 * `#links` point at. github-slugger's rule: lowercase, drop punctuation, one
 * hyphen per space.
 */
function githubAnchor(text: string) {
	return text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s_-]/gu, '')
		.replace(/ /g, '-')
}

function walk(node: MdNode, visit: (node: MdNode) => void) {
	visit(node)
	node.children?.forEach((child) => walk(child, visit))
}

function offsets(node: MdNode) {
	return {
		start: node.position?.start.offset ?? 0,
		end: node.position?.end.offset ?? 0,
	}
}

function applyEdits(source: string, edits: Edit[], from: number, to: number) {
	let result = ''
	let cursor = from
	for (const edit of edits) {
		if (edit.start < from || edit.end > to) continue
		result += source.slice(cursor, edit.start) + edit.text
		cursor = edit.end
	}
	return result + source.slice(cursor, to)
}

function isRepoRelative(url: string) {
	return !/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(url)
}

/**
 * The docs are markdown, the page compiles them as MDX: a bare
 * `Record<string, string>` in a table cell would parse as JSX and drop the
 * whole page to the unhighlighted fallback. Escaped, it is text.
 */
function mdxEscapes(source: string, node: MdNode): Edit[] {
	if (node.type !== 'text' && node.type !== 'html') return []
	if (node.type === 'html' && isAsideTag(node.value ?? '')) return []
	const { start, end } = offsets(node)
	const edits: Edit[] = []
	for (let at = start; at < end; at++) {
		if ('<{}'.includes(source[at]!) && source[at - 1] !== '\\') {
			edits.push({ start: at, end: at, text: '\\', mdx: true })
		}
	}
	return edits
}

/** A fold in a TypeScript example: lines the reader sees collapsed. */
const FOLD_START = /^(\s*)\/\/ #region(?:\s+(.*?))?\s*$/
const FOLD_END = /^\s*\/\/ #endregion\s*$/

function isTypeScript(node: MdNode) {
	return node.type === 'code' && ['ts', 'typescript'].includes(node.lang ?? '')
}

/**
 * The docs fold lines out of an example (imports, setup) between
 * `// #region <label>` and `// #endregion`, so the example still compiles
 * whole. On the page, each fold becomes a CodeHike `!collapse` annotation
 * over its lines, which renders collapsed; the `.md` twin keeps the markers,
 * so a pasted example is complete.
 *
 * What each marker line becomes, by line index: the annotation, or null when
 * the line goes. A marker without its pair stays as written.
 */
function foldMarkers(lines: string[]) {
	const markers = new Map<number, string | null>()
	let open: { line: number; indent: string; label: string } | null = null
	for (const [index, line] of lines.entries()) {
		const fold = FOLD_START.exec(line)
		if (fold) {
			open = { line: index, indent: fold[1] ?? '', label: fold[2] ?? '' }
		} else if (open && FOLD_END.test(line)) {
			const folded = index - open.line - 1
			markers.set(
				open.line,
				folded === 0
					? null
					: `${open.indent}// !collapse(1:${folded}) ${open.label}`.trimEnd(),
			)
			markers.set(index, null)
			open = null
		}
	}
	return markers
}

/** A TypeScript example's code with its folds as `!collapse` annotations. */
function collapseFolds(code: string) {
	const lines = code.split('\n')
	const markers = foldMarkers(lines)
	return lines
		.flatMap((line, index) => {
			if (!markers.has(index)) return [line]
			const marker = markers.get(index)
			return marker == null ? [] : [marker]
		})
		.join('\n')
}

/** `foldMarkers` as MDX-only edits to a TypeScript block in the page source. */
function foldEdits(source: string, node: MdNode): Edit[] {
	if (!isTypeScript(node)) return []
	const { start, end } = offsets(node)
	const lines = source.slice(start, end).split('\n')
	const lineStarts: number[] = []
	let at = start
	for (const line of lines) {
		lineStarts.push(at)
		at += line.length + 1
	}
	return [...foldMarkers(lines)].map(([index, text]) => {
		const lineStart = lineStarts[index]!
		const lineEnd = lineStart + lines[index]!.length
		// A dropped marker takes its newline with it.
		return text === null
			? {
					start: lineStart,
					end: Math.min(lineEnd + 1, end),
					text: '',
					mdx: true,
				}
			: { start: lineStart, end: lineEnd, text, mdx: true }
	})
}

/**
 * The docs write an aside, depth a first-time reader can skip, as
 * `<details>` with a `<summary>` line: closed until the reader opens it.
 * Those tags (and only those, with a plain-text summary) pass through to MDX
 * as JSX; any other HTML stays escaped text.
 */
const ASIDE_TAGS =
	/^(?:\s*(?:<details>|<\/details>|<summary>[^<>{}]*<\/summary>))+\s*$/

function isAsideTag(html: string) {
	return ASIDE_TAGS.test(html)
}

/** Point a link node at `target`, editing only its URL. */
function linkEdit(source: string, node: MdNode, target: string): Edit | null {
	const { start, end } = offsets(node)
	const text = source.slice(start, end)
	// An inline link carries its url in `(…)`; a reference definition after `]:`.
	const urlAt =
		node.type === 'definition'
			? text.indexOf(node.url ?? '', text.indexOf(']:') + 2)
			: text.lastIndexOf(`(${node.url}`) + 1
	if (urlAt < 1) return null
	const urlStart = start + urlAt
	return {
		start: urlStart,
		end: urlStart + (node.url?.length ?? 0),
		text: target,
	}
}

/** Slices of `source` with `edits` applied, plain or MDX-escaped. */
function sourceSlicer(source: string, edits: Edit[]) {
	edits.sort((a, b) => a.start - b.start)
	const markdownEdits = edits.filter((edit) => !edit.mdx)
	return (nodes: MdNode[], { mdx = true } = {}) => {
		const first = nodes[0]
		const last = nodes[nodes.length - 1]
		return first && last
			? applyEdits(
					source,
					mdx ? edits : markdownEdits,
					offsets(first).start,
					offsets(last).end,
				)
			: ''
	}
}

function describe(body: MdNode[]) {
	return (
		metaDescription(
			firstSentence(
				introText(body.find((block) => block.type === 'paragraph')),
			),
		) ?? ''
	)
}

/** The provider table: the first one with these columns, wherever it sits. */
function findProviders(blocks: MdNode[]) {
	let providers: SandcastleProvider[] = []
	for (const block of blocks) {
		walk(block, (node) => {
			if (providers.length === 0 && node.type === 'table') {
				providers = providerRows(node)
			}
		})
	}
	return providers
}

function firstTypeScript(blocks: MdNode[]) {
	const code = findFirst(blocks, isTypeScript)?.value
	return code === undefined ? null : collapseFolds(code)
}

function introText(node: MdNode | undefined) {
	// An intro often leads into a list ("…in isolated sandboxes:"), which reads
	// as cut off once it stands alone.
	return node ? plainText(node).replace(/:$/, '.') : ''
}

/** A section's opening sentence: what the docs index shows under its title. */
function firstSentence(text: string) {
	return text.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? text
}

function findFirst(nodes: MdNode[], match: (node: MdNode) => boolean) {
	let found: MdNode | undefined
	for (const node of nodes) {
		walk(node, (child) => {
			if (!found && match(child)) found = child
		})
	}
	return found
}

function providerRows(table: MdNode | undefined): SandcastleProvider[] {
	const [header, ...rows] = (table?.children ?? []).map((row) =>
		(row.children ?? []).map((cell) => plainText(cell).trim()),
	)
	const column = (name: string) =>
		header?.findIndex((cell) => cell.toLowerCase() === name) ?? -1
	const [name, importPath, type] = ['provider', 'import path', 'type'].map(
		column,
	)
	if (name! < 0 || importPath! < 0 || type! < 0) return []
	return rows.map((cells) => ({
		name: cells[name!] ?? '',
		importPath: cells[importPath!] ?? '',
		type: cells[type!] ?? '',
	}))
}

/** The README's License section, which the landing page closes on. */
function readmeLicense(readme: string) {
	const blocks = (parser.parse(readme) as MdNode).children ?? []
	const heading = blocks.findIndex(
		(node) =>
			node.type === 'heading' &&
			node.depth === 2 &&
			slugifyHeading(plainText(node)) === LICENSE_SECTION,
	)
	const paragraph = heading < 0 ? undefined : blocks[heading + 1]
	return paragraph?.type === 'paragraph' ? introText(paragraph) || null : null
}

/**
 * Build the docs from `docs/guide`: one page per `toc.json` slug, in its
 * order. A page's `# Title` is its title; the rest is its body. Links between
 * pages become site links, other repo-relative links open on GitHub.
 */
export function parseSandcastleGuide({
	toc,
	files,
	readme,
	moves = { redirects: {}, aliases: {} },
}: {
	toc: SandcastleToc
	/** Each listed page's markdown, by slug. */
	files: Record<string, string>
	readme: string
	moves?: SandcastleUrlMoves
}): SandcastleDocs {
	const groupOf = new Map(
		toc.groups.flatMap((group) =>
			group.pages.map((slug) => [slug, group.title] as const),
		),
	)
	groupOf.delete(toc.start)
	const menu = [toc.start, ...groupOf.keys()]
	const offMenu = new Set(
		(toc.offMenu ?? []).filter((slug) => !menu.includes(slug)),
	)
	for (const slug of offMenu) groupOf.set(slug, OFF_MENU_GROUP)
	// Off-menu pages are parsed with the rest, so links to and from them
	// become site links.
	const parsed = [...menu, ...offMenu].map((slug) => {
		const source = files[slug] ?? ''
		const root = parser.parse(source) as MdNode
		const [first, ...rest] = root.children ?? []
		const hasTitle = first?.type === 'heading' && first.depth === 1
		return {
			slug,
			source,
			root,
			file: `${SANDCASTLE_GUIDE_DIR}/${slug}.md`,
			href: `${SANDCASTLE_DOCS_PATH}/${slug}`,
			title: hasTitle ? plainText(first) : slug,
			blocks: hasTitle ? rest : (root.children ?? []),
		}
	})

	// `<repo path>#<GitHub anchor>` → where it lives on this site. GitHub
	// numbers a repeated heading (`options`, `options-1`); the site's ids do
	// not, so a repeat lands on the page's first heading of that name.
	const anchors = new Map<string, string>()
	for (const page of parsed) {
		anchors.set(page.file, page.href)
		const counts = new Map<string, number>()
		for (const block of page.blocks) {
			walk(block, (node) => {
				if (node.type !== 'heading') return
				const text = plainText(node)
				const base = githubAnchor(text)
				const count = counts.get(base) ?? 0
				counts.set(base, count + 1)
				anchors.set(
					`${page.file}#${count === 0 ? base : `${base}-${count}`}`,
					`${page.href}#${slugifyHeading(text)}`,
				)
			})
		}
	}
	// Each alias, from where its reader lands: the old page, or the page it
	// redirects to (a redirect keeps the anchor). An alias to a heading on that
	// same page is an extra id on it; one to another page is a hop.
	const slugs = new Set(parsed.map((page) => page.slug))
	const extraIds = new Map<string, string[]>()
	const hops = new Map<string, Record<string, string>>()
	for (const [from, to] of Object.entries(moves.aliases)) {
		const [fromPage = '', fromAnchor = ''] = from.split('#')
		const landing = slugs.has(fromPage) ? fromPage : moves.redirects[fromPage]
		// The old anchor becomes an `id` in the MDX, so only slug characters.
		if (!landing || !ALIAS_ANCHOR.test(fromAnchor)) continue
		const [toPage = '', toAnchor] = to.split('#')
		if (toPage !== landing) {
			hops.set(landing, {
				...hops.get(landing),
				[fromAnchor]: `${SANDCASTLE_DOCS_PATH}/${to}`,
			})
		} else if (toAnchor) {
			extraIds.set(to, [...(extraIds.get(to) ?? []), fromAnchor])
		}
	}

	const resolveLink = (url: string, fromFile: string) => {
		if (!url.startsWith('#') && !isRepoRelative(url)) return null
		const [path = '', hash] = url.split('#')
		const file = path
			? posix.normalize(posix.join(posix.dirname(fromFile), path))
			: fromFile
		return (
			anchors.get(hash ? `${file}#${hash}` : file) ??
			anchors.get(file) ??
			`${SANDCASTLE_REPO_URL}/blob/${SANDCASTLE_REF}/${file}${hash ? `#${hash}` : ''}`
		)
	}

	const pages = parsed.map((page) => {
		const edits: Edit[] = []
		walk(page.root, (node) => {
			edits.push(...mdxEscapes(page.source, node))
			edits.push(...foldEdits(page.source, node))
			const linked = node.type === 'link' || node.type === 'definition'
			if (linked && node.url) {
				const target = resolveLink(node.url, page.file)
				const edit = target ? linkEdit(page.source, node, target) : null
				if (edit) edits.push(edit)
			}
		})
		// The id the Heading component gives each heading (repeats numbered from
		// `-1`), and before each top-level one, an empty target per old anchor
		// aliased to it. MDX only: the markdown twin has no ids.
		const siteCounts = new Map<string, number>()
		for (const block of page.blocks) {
			walk(block, (node) => {
				if (node.type !== 'heading') return
				const base = slugifyHeading(plainText(node))
				const count = siteCounts.get(base) ?? 0
				siteCounts.set(base, count + 1)
				const anchor = count === 0 ? base : `${base}-${count}`
				if (node !== block) return
				const { start } = offsets(node)
				for (const id of extraIds.get(`${page.slug}#${anchor}`) ?? []) {
					edits.push({
						start,
						end: start,
						text: `<span id="${id}" aria-hidden="true" className="block scroll-mt-[72px]" />\n\n`,
						mdx: true,
					})
				}
			})
		}
		const sourceOf = sourceSlicer(page.source, edits)
		return {
			...page,
			sourceOf,
			page: {
				title: page.title,
				slug: page.slug,
				href: page.href,
				group:
					page.slug === toc.start ? START_GROUP : groupOf.get(page.slug)!,
				description: describe(page.blocks),
				body: sourceOf(page.blocks),
				markdown: sourceOf(page.blocks, { mdx: false }),
				sourceUrl: `${SANDCASTLE_REPO_URL}/blob/${SANDCASTLE_REF}/${page.file}`,
				aliases: hops.get(page.slug) ?? {},
			} satisfies SandcastleDocsPage,
		}
	})

	const onMenu = pages.filter(({ slug }) => !offMenu.has(slug))
	const [start] = onMenu
	const steps = start?.blocks.find(
		(block) => block.type === 'list' && block.ordered,
	)
	return {
		pages: onMenu.map(({ page }) => page),
		offMenu: pages
			.filter(({ slug }) => offMenu.has(slug))
			.map(({ page }) => page),
		start: start?.page ?? null,
		groups: toc.groups
			.map((group) => ({
				title: group.title,
				pages: onMenu
					.filter(
						({ slug }) => slug !== toc.start && group.pages.includes(slug),
					)
					.map(({ page }) => page),
			}))
			.filter((group) => group.pages.length > 0),
		lead: introText(start?.blocks.find((block) => block.type === 'paragraph')),
		steps: (steps?.children ?? []).map(
			(item) => start?.sourceOf(item.children ?? []) ?? '',
		),
		providers: findProviders(onMenu.flatMap(({ blocks }) => blocks)),
		example: firstTypeScript(start?.blocks ?? []),
		license: readmeLicense(readme),
		redirects: moves.redirects,
	}
}

/** Where a slug that is no longer a page redirects, or null. */
export function sandcastleRedirect(docs: SandcastleDocs, slug: string) {
	const pages = [...docs.pages, ...docs.offMenu]
	if (pages.some((page) => page.slug === slug)) return null
	const to = Object.hasOwn(docs.redirects, slug) ? docs.redirects[slug] : null
	return to ? `${SANDCASTLE_DOCS_PATH}/${to}` : null
}

function fetchRepoFile(path: string) {
	return fetchGithubMarkdownFile({
		owner: SANDCASTLE_OWNER,
		repo: SANDCASTLE_REPO,
		path,
		ref: SANDCASTLE_REF,
		revalidate: SANDCASTLE_DOCS_REVALIDATE_SECONDS,
		tags: [SANDCASTLE_DOCS_CACHE_TAG],
		transport: 'raw-only',
	})
}

const MAX_CONCURRENT_DOC_FETCHES = 8

async function fetchGuideFiles(slugs: string[]) {
	const files = new Map<string, string>()
	let failure: { error: unknown } | undefined
	await mapWithConcurrency(slugs, MAX_CONCURRENT_DOC_FETCHES, async (slug) => {
		if (failure) return
		try {
			const markdown = await fetchRepoFile(`${SANDCASTLE_GUIDE_DIR}/${slug}.md`)
			files.set(slug, markdown)
		} catch (error) {
			// Stop taking new pages. Drain active fetches before a retry can start.
			failure ??= { error }
		}
	})
	if (failure) throw failure.error
	return Object.fromEntries(files)
}

async function loadSandcastleDocs(): Promise<SandcastleDocs> {
	// Drain the metadata requests on failure too, so flights never overlap.
	const [readmeResult, tocResult, movesResult] = await Promise.allSettled([
		fetchRepoFile(SANDCASTLE_README),
		fetchRepoFile(SANDCASTLE_TOC).then(
			(json) => JSON.parse(json) as SandcastleToc,
		),
		// Optional: a missing or broken list must not take the docs down.
		fetchRepoFile(SANDCASTLE_URLS).then((json) => {
			const { redirects = {}, aliases = {} } = JSON.parse(
				json,
			) as Partial<SandcastleUrlMoves>
			return { redirects, aliases }
		}),
	])
	if (readmeResult.status === 'rejected') throw readmeResult.reason
	if (tocResult.status === 'rejected') throw tocResult.reason
	const readme = readmeResult.value
	const toc = tocResult.value
	const moves =
		movesResult.status === 'fulfilled'
			? movesResult.value
			: { redirects: {}, aliases: {} }

	const slugs = [
		...new Set([
			toc.start,
			...toc.groups.flatMap((group) => group.pages),
			...(toc.offMenu ?? []),
		]),
	]
	const files = await fetchGuideFiles(slugs)
	return parseSandcastleGuide({ toc, files, readme, moves })
}

// React caches per render. Share this bounded load across renders in the process.
let docsInFlight: Promise<SandcastleDocs> | undefined

export const getSandcastleDocs = cache(() => {
	return (docsInFlight ??= loadSandcastleDocs().finally(() => {
		docsInFlight = undefined
	}))
})

/** `/sandcastle/<slug>`'s redirect, when urls.json says the page moved. */
export async function getSandcastleRedirect(slug: string) {
	return sandcastleRedirect(await getSandcastleDocs(), slug)
}

export async function getSandcastleDocsPage(slug: string) {
	const docs = await getSandcastleDocs()
	const { pages } = docs
	const index = pages.findIndex((page) => page.slug === slug)
	if (index < 0) {
		// An off-menu page has no place in the reading order, so no pager.
		const page = docs.offMenu.find((page) => page.slug === slug)
		return page ? { docs, page, previous: null, next: null } : null
	}
	return {
		docs,
		page: pages[index]!,
		previous: pages[index - 1] ?? null,
		next: pages[index + 1] ?? null,
	}
}

/**
 * Last week's npm downloads, the number Sandcastle is usually described by.
 * Null when the registry does not answer, so the stat drops out rather than
 * printing a zero.
 */
export async function getSandcastleWeeklyDownloads(): Promise<number | null> {
	try {
		const response = await fetch(
			`https://api.npmjs.org/downloads/point/last-week/${SANDCASTLE_PACKAGE}`,
			{ next: { revalidate: SANDCASTLE_DOCS_REVALIDATE_SECONDS } },
		)
		if (!response.ok) return null
		const { downloads } = (await response.json()) as { downloads?: unknown }
		return typeof downloads === 'number' ? downloads : null
	} catch {
		return null
	}
}

/** Site links in the markdown twins become absolute, for a reader off-site. */
function absoluteLinks(markdown: string, baseUrl: string) {
	return markdown.replace(/\]\(\//g, `](${baseUrl}/`)
}

/** One docs page as markdown: what "Copy page" copies and `.md` serves. */
export function sandcastlePageMarkdown(
	page: SandcastleDocsPage,
	baseUrl: string,
) {
	return `# ${page.title}

Sandcastle docs: ${baseUrl}${page.href}

${absoluteLinks(page.markdown, baseUrl)}
`
}

/** Every docs page in sidebar order, as one markdown file. */
export function sandcastleDocsMarkdown(docs: SandcastleDocs, baseUrl: string) {
	return `# Sandcastle

${docs.lead}

Install with \`npm install --save-dev ${SANDCASTLE_PACKAGE}\`. Source: ${SANDCASTLE_GUIDE_URL}

${docs.pages.map((page) => sandcastlePageMarkdown(page, baseUrl)).join('\n')}`
}
