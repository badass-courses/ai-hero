// From apps/ai-hero: pnpm exec dotenv -- tsx scripts/typesense-cleanup.ts [--apply]
// The database and collection must belong to the same environment.
import Typesense from 'typesense'

import { closeDatabasePool } from '../src/db/client'
import { backfillSearchBodies } from '../src/lib/typesense-search-body-backfill'

async function main() {
	const args = process.argv.slice(2)
	if (args.length > 1 || (args.length === 1 && args[0] !== '--apply')) {
		throw new Error('Usage: tsx scripts/typesense-cleanup.ts [--apply]')
	}
	const host = process.env.NEXT_PUBLIC_TYPESENSE_HOST
	const apiKey = process.env.TYPESENSE_WRITE_API_KEY
	const collection = process.env.NEXT_PUBLIC_TYPESENSE_COLLECTION_NAME
	if (!host || !apiKey || !collection) {
		throw new Error(
			'Set NEXT_PUBLIC_TYPESENSE_HOST, TYPESENSE_WRITE_API_KEY and NEXT_PUBLIC_TYPESENSE_COLLECTION_NAME',
		)
	}
	const client = new Typesense.Client({
		nodes: [{ host, port: 443, protocol: 'https' }],
		apiKey,
		connectionTimeoutSeconds: 10,
	})
	try {
		const result = await backfillSearchBodies({
			client,
			collection,
			mode: args[0] === '--apply' ? 'cleanup' : 'dry-run',
		})
		console.log(JSON.stringify(result))
	} catch {
		// Provider errors can contain content. Do not print their raw payloads.
		throw new Error(
			'Cleanup did not finish. Verify the database, collection and optional non-stored search_body schema; rerun the dry run before retrying.',
		)
	}
}

main()
	.finally(closeDatabasePool)
	.catch((error: unknown) => {
		console.error(
			error instanceof Error ? error.message : 'Typesense cleanup failed',
		)
		process.exitCode = 1
	})
