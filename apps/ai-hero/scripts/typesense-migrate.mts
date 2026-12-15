import fs from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import Typesense, { Errors } from 'typesense'

import { closeDatabasePool } from '../src/db/client'
import {
	parseIndexExport,
	planIndexMaintenance,
} from '../src/lib/typesense-index-maintenance'
import { loadIndexSourceMetadata } from '../src/lib/typesense-search-body-backfill'
import {
	hasSearchBodySchema,
	SEARCH_BODY_FIELD,
} from '../src/lib/typesense-search-body-schema'

const args = new Set(process.argv.slice(2))
const apply = args.has('--apply')
const swapAlias = args.has('--swap-alias')
const deleteCandidate = args.has('--delete-candidate')
const addField = args.has('--add-search-body')

function readArg(name: string) {
	const withEquals = [...args].find((arg) => arg.startsWith(`${name}=`))
	if (withEquals) return withEquals.slice(name.length + 1)
	const index = process.argv.indexOf(name, 2)
	return index >= 0 ? process.argv[index + 1] : undefined
}

async function main() {
	const host = process.env.NEXT_PUBLIC_TYPESENSE_HOST
	const apiKey = process.env.TYPESENSE_WRITE_API_KEY
	const source =
		readArg('--source') ||
		process.env.TYPESENSE_COLLECTION_NAME ||
		process.env.NEXT_PUBLIC_TYPESENSE_COLLECTION_NAME
	if (!host || !apiKey || !source)
		throw new Error('Set Typesense host, write key and source collection')
	const client = new Typesense.Client({
		nodes: [
			{
				host,
				port: Number(process.env.NEXT_PUBLIC_TYPESENSE_PORT ?? 443),
				protocol: process.env.NEXT_PUBLIC_TYPESENSE_PROTOCOL ?? 'https',
			},
		],
		apiKey,
		connectionTimeoutSeconds: 60,
	})
	const schema = await client.collections(source).retrieve()
	if (addField) {
		if (hasSearchBodySchema(schema.fields)) {
			console.log('search_body already has the required schema')
			return
		}
		if (schema.fields?.some(({ name }) => name === SEARCH_BODY_FIELD.name)) {
			throw new Error(
				'Existing search_body has a different schema; rebuild a candidate collection',
			)
		}
		const patch = { fields: [SEARCH_BODY_FIELD] }
		if (!apply) {
			console.log(
				JSON.stringify({
					method: 'PATCH',
					collection: schema.name,
					body: patch,
				}),
			)
			return
		}
		await client.collections(schema.name).update(patch)
		const after = await client.collections(schema.name).retrieve()
		if (!hasSearchBodySchema(after.fields))
			throw new Error('search_body schema readback failed')
		console.log('search_body schema verified')
		return
	}

	const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
	const target = readArg('--target') || `${source}_public_${stamp}`
	const backup = readArg('--backup') || `${source}_public_backup_${stamp}`
	const alias = readArg('--alias') || source
	if (new Set([schema.name, backup, target]).size !== 3)
		throw new Error('Source, backup and target collections must differ')
	if (
		swapAlias &&
		(alias === schema.name ||
			deleteCandidate ||
			alias === target ||
			alias === backup)
	) {
		throw new Error('Use a non-collection alias, and do not delete its target')
	}

	const exported = parseIndexExport(
		await client.collections(schema.name).documents().export(),
	)
	const sources = await loadIndexSourceMetadata(
		exported.map(({ id }) => id),
		apply,
	)
	const dictionary = new Map(
		exported.flatMap(({ id, description }) =>
			typeof description === 'string' ? [[id, description] as const] : [],
		),
	)
	const plan = planIndexMaintenance(exported, sources, dictionary)
	const documents = plan.flatMap((entry) =>
		entry.action === 'delete' ? [] : [entry.document],
	)
	if (documents.length === 0)
		throw new Error('Refusing to create an empty public collection')
	console.log(
		JSON.stringify({
			mode: apply ? 'apply' : 'dry-run',
			target,
			backup,
			alias,
			swapAlias,
			retain: documents.length,
			remove: exported.length - documents.length,
		}),
	)
	if (!apply) return

	const retainedFields = (schema.fields ?? []).filter(
		({ name }) => name !== SEARCH_BODY_FIELD.name,
	)
	for (const name of [backup, target]) {
		try {
			await client.collections(name).retrieve()
			throw new Error('Candidate or backup already exists')
		} catch (error) {
			if (!(error instanceof Errors.ObjectNotFound)) throw error
		}
	}
	const output =
		readArg('--export-path') ||
		join(process.env.TMPDIR || homedir(), `${target}.ndjson`)
	// A backup of the safe shape, never a raw copy of the old index.
	fs.writeFileSync(
		output,
		documents
			.map(({ search_body: _text, ...doc }) => JSON.stringify(doc))
			.join('\n'),
		{ flag: 'wx', mode: 0o600 },
	)
	for (const name of [backup, target]) {
		const candidate = {
			name,
			fields: [...retainedFields, SEARCH_BODY_FIELD],
			enable_nested_fields: schema.enable_nested_fields,
			default_sorting_field: schema.default_sorting_field,
		}
		await client.collections().create(candidate)
		const created = await client.collections(name).retrieve()
		if (!hasSearchBodySchema(created.fields))
			throw new Error('Candidate search_body schema readback failed')
		const docs = client.collections(name).documents()
		for (let i = 0; i < documents.length; i += 100) {
			const batch = documents.slice(i, i + 100)
			const result = await docs.import(batch, { action: 'upsert' })
			if (
				result.length !== batch.length ||
				result.some((row) => row.success !== true)
			)
				throw new Error('Candidate import incomplete')
		}
		const result = await docs.search({
			q: '*',
			query_by: 'title',
			filter_by: 'visibility:=public && state:=published',
			per_page: 0,
			highlight_fields: 'none',
		})
		if (result.found !== documents.length)
			throw new Error('Candidate count or visibility mismatched')
	}

	if (swapAlias) {
		await client.aliases().upsert(alias, { collection_name: target })
		if ((await client.aliases(alias).retrieve()).collection_name !== target)
			throw new Error('Alias readback failed')
	}
	if (deleteCandidate) await client.collections(target).delete()
}

main()
	.finally(closeDatabasePool)
	.catch(() => {
		// The Typesense SDK can include submitted text in errors.
		console.error(
			'Typesense migration did not finish. Verify schema, names, database and credentials before retrying.',
		)
		process.exitCode = 1
	})
