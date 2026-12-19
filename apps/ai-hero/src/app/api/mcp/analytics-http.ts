import type { NextRequest } from 'next/server'
import { Schema } from 'effect'
import { ENGAGED_READERS_SEMANTICS } from '@/lib/analytics/engaged-readers-contract'
import type { RequestAuth } from '@/server/ability-for-request'
import type { SurfaceEntry, SurfaceName } from '@/lib/analytics'
import { patGrants, headers } from './auth'
import { plan } from './plan'
import { allowed } from './policy'
import { httpRead } from './server'
import type { QueryMeta } from './reads'

export async function analyticsView(
	request: NextRequest,
	verified: RequestAuth,
	extraHeaders?: Record<string, string>,
) {
	const grants = await patGrants(request, verified)
	const responseHeaders = { ...extraHeaders, ...headers }
	const reject = (status: number, code: string, surface?: string) =>
		Response.json(
			{
				ok: false,
				endpoint: '/api/analytics',
				surface,
				error: {
					code,
					message:
						status === 503 && surface === 'newsletter/engaged-readers'
							? 'Drovr did not return engaged reader counts through the aggregate credential. Unavailable is not zero.'
							: 'Analytics read unavailable',
				},
				fix: 'Use a current analytics:read PAT and an aggregate from GET /api/analytics.',
				next_actions: [
					{
						command: 'GET /api/analytics',
						description: 'List permitted analytics reads',
					},
				],
			},
			{ status, headers: responseHeaders },
		)
	if (!grants) return reject(401, 'AUTH_REQUIRED')
	if (!grants.has('analytics:read')) return reject(403, 'FORBIDDEN')
	const selected = new Map<string, (typeof plan.http.entries)[number]>()
	for (const entry of plan.http.entries) {
		if (!allowed(grants, 'http', entry.name)) continue
		if (entry.name.startsWith('analytics__'))
			selected.set(entry.capability.contract.name, entry)
		if (entry.name === 'drovr__newsletter_signups')
			selected.set('newsletter/signups', entry)
		if (entry.name === 'drovr__newsletter_engaged_readers')
			selected.set('newsletter/engaged-readers', entry)
	}
	const instructions = [
		'Aggregate reports only. Revenue is in USD major units. Compare matching windows and product filters. Missing evidence is not zero.',
		'The same scoped aih_pat_* bearer token also works on Streamable HTTP MCP (POST /api/mcp) and HTTP (GET /api/capabilities) for aggregate analytics, CMS reads including drafts (with content:read), and Drovr audience/email aggregates. See GET /api or /llms.txt for setup.',
	]
	if (selected.has('newsletter/engaged-readers'))
		instructions.push(
			'For newsletter/engaged-readers use windows=7,30,90 by default. ' +
				ENGAGED_READERS_SEMANTICS.join(' '),
		)
	function schema(surface: string) {
		const contract = selected.get(surface)?.capability.contract
		if (!contract) return undefined
		const data = Schema.toJsonSchemaDocument(contract.output.fields.data)
		return {
			supports: Object.keys(contract.input.fields),
			data: { ...data.schema, $defs: data.definitions },
		}
	}
	return {
		instructions,
		schema,
		reject,
		has: (surface: string) => selected.has(surface),
		description: (surface: string) =>
			selected.get(surface)?.capability.contract.description,
		catalog: (entries: readonly SurfaceEntry[]) =>
			entries
				.filter((entry) => selected.has(entry.name))
				.map(({ name, category, provider }) => ({
					name,
					category,
					provider,
					description: selected.get(name)?.capability.contract.description,
				})),
		async query(
			surface: SurfaceName,
			params: URLSearchParams,
			windows?: readonly number[],
		) {
			const entry = selected.get(surface)
			if (!entry) return reject(403, 'FORBIDDEN', surface)
			const args = Object.fromEntries(
				Object.keys(entry.capability.contract.input.fields)
					.filter((key) => params.has(key))
					.map((key) => [
						key,
						key === 'windows'
							? windows
							: key === 'limit'
								? Number(params.get(key))
								: params.get(key),
					]),
			)
			const start = Date.now()
			let meta: QueryMeta | undefined
			const response = await httpRead(grants, entry.name, args, (value) => {
				meta = value
			})
			if (response.status === 400)
				return reject(400, 'INVALID_ARGUMENTS', surface)
			if (response.status === 403) return reject(403, 'FORBIDDEN', surface)
			const body = await response.json().catch(() => null)
			if (!response.ok || !body) {
				if (body?.code === 'not_found') return reject(404, 'NOT_FOUND', surface)
				if (body?.code === 'refused') return reject(422, 'REFUSED', surface)
				return reject(503, 'UNAVAILABLE', surface)
			}
			return {
				ok: true as const,
				data: body.data,
				meta: meta ?? { truncated: false, queryTimeMs: Date.now() - start },
			}
		},
	}
}
