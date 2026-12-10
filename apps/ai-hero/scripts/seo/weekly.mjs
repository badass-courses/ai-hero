#!/usr/bin/env node
// @ts-nocheck — standalone ops script run by node directly; the app typecheck includes scripts/*.mjs.
// Weekly SEO/AEO measurement for aihero.dev (and optionally a second site).
//
// Read-only. Crawls the public sitemap, records page health, diffs against the
// last snapshot, ranks the defects it found on one scale, and writes a dated
// markdown report. It never submits, pings, edits or merges anything.
//
//   node scripts/seo/weekly.mjs [--site https://www.aihero.dev]
//        [--state-dir ~/.local/state/aih-seo] [--report-dir <dir>/runs]
//        [--limit N] [--concurrency 6] [--no-links]
//
// Search Console / GA4 come from OpenSEO and are pulled by the agent step, not
// here. When no OpenSEO machine credentials are in the environment the report
// says "not connected" for that panel; it never prints zero.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const args = parseArgs(process.argv.slice(2))
const SITE = (args.site ?? 'https://www.aihero.dev').replace(/\/$/, '')
const HOST = new URL(SITE).host
const STATE_DIR = expand(
	args['state-dir'] ?? path.join(os.homedir(), '.local/state/aih-seo'),
)
const REPORT_DIR = expand(
	args['report-dir'] ??
		path.join(
			os.homedir(),
			'Code/badass-courses/aih-launch/.brain/projects/seo/runs',
		),
)
const LIMIT = Number(args.limit ?? 0) || Infinity
const CONCURRENCY = Number(args.concurrency ?? 6)
const CHECK_LINKS = !args['no-links']
const UA = 'AIHeroSEO-Weekly/1.0 (+read-only audit)'
const AI_BOTS = [
	'GPTBot',
	'OAI-SearchBot',
	'ChatGPT-User',
	'ClaudeBot',
	'Claude-User',
	'PerplexityBot',
	'Google-Extended',
	'Applebot-Extended',
	'CCBot',
]
const today = new Date().toISOString().slice(0, 10)

function parseArgs(argv) {
	const out = {}
	for (let i = 0; i < argv.length; i++) {
		if (!argv[i].startsWith('--')) continue
		const key = argv[i].slice(2)
		const next = argv[i + 1]
		if (next === undefined || next.startsWith('--')) out[key] = true
		else {
			out[key] = next
			i++
		}
	}
	return out
}
function expand(p) {
	return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p
}

async function get(url, { method = 'GET', ua = UA, headers = {} } = {}) {
	const t0 = performance.now()
	try {
		const res = await fetch(url, {
			method,
			redirect: 'manual',
			headers: { 'user-agent': ua, ...headers },
			signal: AbortSignal.timeout(30000),
		})
		const text = method === 'HEAD' ? '' : await res.text()
		return {
			status: res.status,
			location: res.headers.get('location'),
			text,
			ms: Math.round(performance.now() - t0),
			bytes: Buffer.byteLength(text),
		}
	} catch (error) {
		return { status: 0, error: String(error), text: '', ms: 0, bytes: 0 }
	}
}

function decode(s) {
	return s
		.replace(/&#39;|&#x27;/g, "'")
		.replace(/&quot;/g, '"')
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.trim()
}

function parsePage(html, url) {
	const head = html.split(/<\/head>/i)[0] ?? html
	// The first <title> in <head>. SVG <title> elements (spinners) live in <body>.
	const title = decode(head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '')
	const desc = decode(
		head.match(/<meta[^>]+name="description"[^>]+content="([^"]*)"/i)?.[1] ??
			head.match(/<meta[^>]+content="([^"]*)"[^>]+name="description"/i)?.[1] ??
			'',
	)
	const canonical =
		head.match(/<link[^>]+rel="canonical"[^>]+href="([^"]*)"/i)?.[1] ?? null
	const robots =
		head.match(/<meta[^>]+name="robots"[^>]+content="([^"]*)"/i)?.[1] ?? ''
	const types = new Set()
	for (const m of html.matchAll(
		/<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi,
	)) {
		try {
			const walk = (n) => {
				if (Array.isArray(n)) return n.forEach(walk)
				if (n && typeof n === 'object') {
					const t = n['@type']
					for (const x of Array.isArray(t) ? t : t ? [t] : []) types.add(x)
					if (n['@graph']) walk(n['@graph'])
				}
			}
			walk(JSON.parse(m[1]))
		} catch {}
	}
	const body = html
		.replace(/<script[\s\S]*?<\/script>/gi, ' ')
		.replace(/<style[\s\S]*?<\/style>/gi, ' ')
	const words = body
		.replace(/<[^>]+>/g, ' ')
		.split(/\s+/)
		.filter(Boolean).length
	const links = new Set()
	for (const m of html.matchAll(/<a[^>]+href="([^"#]+)[^"]*"/gi)) {
		try {
			const u = new URL(decode(m[1]), url)
			if (u.host === HOST && /^https?:$/.test(u.protocol))
				links.add(u.origin + (u.pathname.replace(/\/$/, '') || ''))
		} catch {}
	}
	return {
		title,
		desc,
		canonical,
		noindex: /noindex/i.test(robots),
		jsonld: [...types].sort(),
		words,
		links: [...links],
	}
}

async function pool(items, n, fn) {
	const out = new Array(items.length)
	let i = 0
	await Promise.all(
		Array.from({ length: n }, async () => {
			while (i < items.length) {
				const k = i++
				out[k] = await fn(items[k], k)
			}
		}),
	)
	return out
}

function section(url) {
	const p = new URL(url).pathname.split('/')[1] ?? ''
	const known = ['ai-coding-dictionary', 'sandcastle', 'workshops', 'tutorials', 'cohorts', 'skills']
	return known.find((s) => p === s) ?? (p.startsWith('skills-') ? 'skills' : 'posts/other')
}
const norm = (u) => u.replace(/\/$/, '')

// ---------------------------------------------------------------- measure
const sm = await get(`${SITE}/sitemap.xml`)
if (sm.status !== 200) {
	console.error(`sitemap ${SITE}/sitemap.xml returned ${sm.status}`)
	process.exit(2)
}
const entries = [...sm.text.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => ({
	url: m[1].match(/<loc>([^<]+)<\/loc>/)[1],
	lastmod: m[1].match(/<lastmod>([^<]+)<\/lastmod>/)?.[1] ?? null,
}))
const sample = entries.slice(0, LIMIT)
const sitemapSet = new Set(sample.map((e) => norm(e.url)))

const pages = {}
await pool(sample, CONCURRENCY, async (e) => {
	const r = await get(e.url)
	pages[e.url] = {
		status: r.status,
		location: r.location,
		ttfbMs: r.ms,
		htmlBytes: r.bytes,
		lastmod: e.lastmod,
		section: section(e.url),
		...(r.status === 200 ? parsePage(r.text, e.url) : {}),
	}
})

// internal links outside the sitemap: HEAD each unique target once
const linkReport = { broken: {}, redirecting: {}, checked: 0 }
if (CHECK_LINKS) {
	const inbound = new Map()
	for (const [u, p] of Object.entries(pages))
		for (const l of p.links ?? []) {
			if (!inbound.has(l)) inbound.set(l, new Set())
			inbound.get(l).add(u)
		}
	for (const [u, p] of Object.entries(pages))
		p.inbound = [...(inbound.get(norm(u)) ?? [])].filter((x) => norm(x) !== norm(u)).length
	const targets = [...inbound.keys()].filter((t) => !sitemapSet.has(t) && t !== SITE)
	await pool(targets, CONCURRENCY, async (t) => {
		const r = await get(t, { method: 'HEAD' })
		linkReport.checked++
		if (r.status >= 400 || r.status === 0)
			linkReport.broken[t] = { status: r.status, from: inbound.get(t).size }
		else if (r.status >= 300)
			linkReport.redirecting[t] = { status: r.status, to: r.location, from: inbound.get(t).size }
	})
}

// crawler access, robots, llms.txt
const robots = await get(`${SITE}/robots.txt`)
const llms = await get(`${SITE}/llms.txt`)
const botAccess = {}
await pool(AI_BOTS, 4, async (bot) => {
	const r = await get(`${SITE}/`, { ua: `Mozilla/5.0 (compatible; ${bot}/1.0)` })
	botAccess[bot] = r.status
})

// ------------------------------------------------------------- findings
const P = Object.entries(pages)
const ok = P.filter(([, p]) => p.status === 200)
const findings = []
const add = (f) => findings.push(f)

const brokenTargets = Object.entries(linkReport.broken)
if (brokenTargets.length)
	add({
		id: 'broken-internal-link',
		title: `${brokenTargets.length} broken internal link target(s): ${brokenTargets
			.slice(0, 3)
			.map(([t]) => new URL(t).pathname)
			.join(', ')}`,
		pages: Math.max(...brokenTargets.map(([, v]) => v.from)),
		impact: 8,
		effort: 1,
		kind: 'repair',
		evidence: brokenTargets
			.slice(0, 5)
			.map(([t, v]) => `${t} -> ${v.status}, linked from ${v.from} page(s)`),
	})
const nonOk = P.filter(([, p]) => p.status !== 200)
if (nonOk.length)
	add({
		id: 'sitemap-non-200',
		title: `${nonOk.length} sitemap URL(s) do not return 200`,
		pages: nonOk.length,
		impact: 9,
		effort: 2,
		kind: 'repair',
		evidence: nonOk.slice(0, 5).map(([u, p]) => `${u} -> ${p.status}`),
	})
const noindex = ok.filter(([, p]) => p.noindex)
if (noindex.length)
	add({
		id: 'noindex-in-sitemap',
		title: `${noindex.length} sitemap URL(s) are noindex`,
		pages: noindex.length,
		impact: 9,
		effort: 1,
		kind: 'repair',
		evidence: noindex.slice(0, 5).map(([u]) => u),
	})
const canonBad = ok.filter(([u, p]) => p.canonical && norm(p.canonical) !== norm(u))
if (canonBad.length)
	add({
		id: 'canonical-mismatch',
		title: `${canonBad.length} sitemap URL(s) canonical to a different URL`,
		pages: canonBad.length,
		impact: 7,
		effort: 2,
		kind: 'repair',
		evidence: canonBad.slice(0, 5).map(([u, p]) => `${u} -> ${p.canonical}`),
	})
const group = (key) => {
	const m = new Map()
	for (const [u, p] of ok) {
		const k = (p[key] ?? '').toLowerCase()
		if (!k) continue
		m.set(k, [...(m.get(k) ?? []), u])
	}
	return [...m.values()].filter((v) => v.length > 1)
}
const dupTitles = group('title')
if (dupTitles.length)
	add({
		id: 'duplicate-title',
		title: `${dupTitles.length} duplicate title group(s), ${dupTitles.flat().length} pages`,
		pages: dupTitles.flat().length,
		impact: 5,
		effort: 2,
		kind: 'consolidate',
		evidence: dupTitles.slice(0, 4).map((g) => g.join('  ==  ')),
	})
const noDesc = ok.filter(([, p]) => !p.desc)
if (noDesc.length)
	add({
		id: 'missing-description',
		title: `${noDesc.length} page(s) with no meta description`,
		pages: noDesc.length,
		impact: 4,
		effort: 1,
		kind: 'refresh',
		evidence: noDesc.slice(0, 5).map(([u]) => u),
	})
const shortDesc = ok.filter(([, p]) => p.desc && p.desc.length < 70)
if (shortDesc.length)
	add({
		id: 'short-description',
		title: `${shortDesc.length} page(s) with a meta description under 70 characters`,
		pages: shortDesc.length,
		impact: 3,
		effort: 3,
		kind: 'refresh',
		evidence: shortDesc.slice(0, 5).map(([u, p]) => `${u} (${p.desc.length}): ${p.desc}`),
	})
const longTitle = ok.filter(([, p]) => p.title.length > 65)
if (longTitle.length)
	add({
		id: 'long-title',
		title: `${longTitle.length} page(s) with a title over 65 characters (truncates in results)`,
		pages: longTitle.length,
		impact: 3,
		effort: 2,
		kind: 'refresh',
		evidence: longTitle.slice(0, 5).map(([u, p]) => `${u} (${p.title.length}): ${p.title}`),
	})
const noSchema = ok.filter(
	([, p]) => p.jsonld.filter((t) => !['Organization', 'WebSite'].includes(t)).length === 0,
)
if (noSchema.length) {
	const bySection = {}
	for (const [, p] of noSchema) bySection[p.section] = (bySection[p.section] ?? 0) + 1
	add({
		id: 'no-page-schema',
		title: `${noSchema.length} page(s) have only Organization/WebSite JSON-LD (${Object.entries(bySection)
			.map(([k, v]) => `${k}: ${v}`)
			.join(', ')})`,
		pages: noSchema.length,
		impact: 4,
		effort: 3,
		kind: 'aeo-fix',
		evidence: noSchema.slice(0, 4).map(([u]) => u),
	})
}
const orphans = ok.filter(
	([u, p]) => CHECK_LINKS && p.inbound === 0 && new URL(u).pathname !== '/',
)
if (orphans.length)
	add({
		id: 'orphan-page',
		title: `${orphans.length} sitemap page(s) with no internal link from any other sitemap page`,
		pages: orphans.length,
		impact: 4,
		effort: 2,
		kind: 'repair',
		evidence: orphans.slice(0, 6).map(([u]) => u),
	})
const thin = ok.filter(([, p]) => p.words < 150)
if (thin.length)
	add({
		id: 'thin-page',
		title: `${thin.length} page(s) under 150 words of body text`,
		pages: thin.length,
		impact: 3,
		effort: 5,
		kind: 'refresh',
		evidence: thin.slice(0, 5).map(([u, p]) => `${u} (${p.words} words)`),
	})
const heavy = ok.filter(([, p]) => p.htmlBytes > 500_000)
if (heavy.length)
	add({
		id: 'heavy-html',
		title: `${heavy.length} page(s) ship over 500 KB of HTML (perf desk owns the fix)`,
		pages: heavy.length,
		impact: 4,
		effort: 5,
		kind: 'repair',
		evidence: heavy.slice(0, 5).map(([u, p]) => `${u} (${Math.round(p.htmlBytes / 1024)} KB)`),
	})
const slow = ok.filter(([, p]) => p.ttfbMs > 800)
if (slow.length)
	add({
		id: 'slow-ttfb',
		title: `${slow.length} page(s) with TTFB over 800 ms from this host`,
		pages: slow.length,
		impact: 5,
		effort: 4,
		kind: 'repair',
		evidence: slow.slice(0, 5).map(([u, p]) => `${u} (${p.ttfbMs} ms)`),
	})
const blocked = Object.entries(botAccess).filter(([, s]) => s !== 200)
if (blocked.length)
	add({
		id: 'ai-crawler-blocked',
		title: `AI crawler user agents refused: ${blocked.map(([b, s]) => `${b} ${s}`).join(', ')}`,
		pages: ok.length,
		impact: 10,
		effort: 2,
		kind: 'aeo-fix',
		evidence: blocked.map(([b, s]) => `${b} got HTTP ${s} on /`),
	})
if (robots.status !== 200)
	add({
		id: 'robots-missing',
		title: `robots.txt returned ${robots.status}`,
		pages: ok.length,
		impact: 8,
		effort: 1,
		kind: 'repair',
		evidence: [`${SITE}/robots.txt -> ${robots.status}`],
	})
if (llms.status !== 200)
	add({
		id: 'llms-missing',
		title: `llms.txt returned ${llms.status}`,
		pages: 1,
		impact: 2,
		effort: 1,
		kind: 'aeo-fix',
		evidence: [`${SITE}/llms.txt -> ${llms.status}`],
	})
const lastmodMissing = sample.filter((e) => !e.lastmod).length
if (lastmodMissing > sample.length * 0.3)
	add({
		id: 'sitemap-lastmod-missing',
		title: `${lastmodMissing} of ${sample.length} sitemap entries have no lastmod`,
		pages: lastmodMissing,
		impact: 2,
		effort: 3,
		kind: 'repair',
		evidence: ['Honest omission is fine for undated pages; only worry if content pages lack it.'],
	})

// score: impact x (1 + log10 pages) / effort, so a one-hour fix that touches
// the whole site beats a day of work on a corner of it.
for (const f of findings)
	f.score = +((f.impact * (1 + Math.log10(Math.max(f.pages, 1)))) / f.effort).toFixed(2)
findings.sort((a, b) => b.score - a.score)

// ------------------------------------------------------------- snapshot diff
fs.mkdirSync(path.join(STATE_DIR, 'snapshots'), { recursive: true })
const snapFile = path.join(STATE_DIR, 'snapshots', `${HOST}-${today}.json`)
const prevFile = fs
	.readdirSync(path.join(STATE_DIR, 'snapshots'))
	.filter((f) => f.startsWith(`${HOST}-`) && f !== path.basename(snapFile))
	.sort()
	.pop()
const prev = prevFile
	? JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'snapshots', prevFile), 'utf8'))
	: null
const slim = Object.fromEntries(
	P.map(([u, p]) => [
		u,
		{ status: p.status, title: p.title, desc: p.desc, canonical: p.canonical, jsonld: p.jsonld, words: p.words, htmlBytes: p.htmlBytes, ttfbMs: p.ttfbMs },
	]),
)
fs.writeFileSync(
	snapFile,
	JSON.stringify({ site: SITE, date: today, findings: findings.map((f) => f.id), pages: slim }),
)
const diff = { added: [], removed: [], changedTitle: [], statusChanged: [], newFindings: [], resolved: [] }
if (prev) {
	for (const u of Object.keys(slim)) {
		if (!prev.pages[u]) diff.added.push(u)
		else {
			if (prev.pages[u].title !== slim[u].title) diff.changedTitle.push(u)
			if (prev.pages[u].status !== slim[u].status)
				diff.statusChanged.push(`${u} ${prev.pages[u].status} -> ${slim[u].status}`)
		}
	}
	for (const u of Object.keys(prev.pages)) if (!slim[u]) diff.removed.push(u)
	diff.newFindings = findings.map((f) => f.id).filter((id) => !prev.findings.includes(id))
	diff.resolved = prev.findings.filter((id) => !findings.some((f) => f.id === id))
}

// -------------------------------------------------------------- panels
const gsc =
	process.env.OPENSEO_CF_ACCESS_CLIENT_ID && process.env.OPENSEO_CF_ACCESS_CLIENT_SECRET
		? 'credentials present; the Search Console pull runs in the agent step, not this script'
		: 'not connected (no OpenSEO machine credentials leased to this run)'

// ---------------------------------------------------------------- report
const top = findings[0]
const med = (a) => (a.length ? a.sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0)
const L = []
L.push(`# ${HOST} weekly SEO/AEO run, ${today}`, '')
L.push(
	`Measured ${ok.length} of ${sample.length} sitemap URLs (${P.length - ok.length} non-200). Read-only: nothing was submitted, pinged, edited or merged.`,
	'',
)
L.push('## Next best action', '')
if (top)
	L.push(
		`**${top.kind}: ${top.title}** (score ${top.score}, impact ${top.impact}, effort ${top.effort}, ${top.pages} page(s)).`,
		'',
		...top.evidence.map((e) => `- ${e}`),
		'',
		'Draft one small PR for this fix. Do not touch sale pages, prices, coupons or checkout. Barnum merges.',
		'',
	)
else L.push('Nothing beat the bar this week. Measure-only run.', '')
L.push('## Ranked findings', '', '| # | score | kind | finding |', '|---|---|---|---|')
findings.forEach((f, i) => L.push(`| ${i + 1} | ${f.score} | ${f.kind} | ${f.title.replace(/\|/g, '/')} |`))
L.push('', '## Evidence', '')
for (const f of findings) L.push(`### ${f.id}`, ...f.evidence.map((e) => `- ${e}`), '')
L.push('## Vitals', '')
L.push(
	`- TTFB median ${med(ok.map(([, p]) => p.ttfbMs))} ms (one fetch per page from this host: a trend, not truth)`,
	`- HTML median ${Math.round(med(ok.map(([, p]) => p.htmlBytes)) / 1024)} KB, max ${Math.round(Math.max(0, ...ok.map(([, p]) => p.htmlBytes)) / 1024)} KB`,
	`- Internal link targets outside the sitemap: ${linkReport.checked} checked, ${Object.keys(linkReport.broken).length} broken, ${Object.keys(linkReport.redirecting).length} redirecting`,
	'- Core Web Vitals field data: not in this script (PageSpeed API quota; the perf desk owns it).',
	'',
)
L.push('## Crawler access', '', `robots.txt ${robots.status}, llms.txt ${llms.status}.`, '')
L.push(...Object.entries(botAccess).map(([b, s]) => `- ${b}: HTTP ${s}`), '')
L.push('## Search Console / GA4', '', gsc, '')
L.push('## Since last run', '')
if (!prev) L.push('First run for this site: baseline written, no diff.')
else
	L.push(
		`Compared with ${prev.date}.`,
		`- New URLs: ${diff.added.length}; removed: ${diff.removed.length}; title changes: ${diff.changedTitle.length}`,
		`- Status changes: ${diff.statusChanged.slice(0, 10).join('; ') || 'none'}`,
		`- New findings: ${diff.newFindings.join(', ') || 'none'}; resolved: ${diff.resolved.join(', ') || 'none'}`,
	)
L.push(
	'',
	'## Not done',
	'',
	'- Answer-engine sample (ChatGPT, Claude, Perplexity, Gemini): run by the agent step; see its section if present.',
	'- Backlinks, keyword and SERP panels cost credits and run monthly, not weekly.',
	'',
)
fs.mkdirSync(REPORT_DIR, { recursive: true })
// Never overwrite an earlier report: a second run on the same day gets a time suffix.
let out = path.join(REPORT_DIR, `${HOST}-${today}.md`)
if (fs.existsSync(out)) {
	const hhmm = new Date().toISOString().slice(11, 16).replace(':', '')
	out = path.join(REPORT_DIR, `${HOST}-${today}-${hhmm}.md`)
}
fs.writeFileSync(out, L.join('\n'))
console.log(`wrote ${out}`)
console.log(`top: ${top ? `${top.id} (${top.score})` : 'none'}; findings ${findings.length}`)
