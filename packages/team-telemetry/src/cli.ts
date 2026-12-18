import { parseArgs } from 'node:util'
import { Effect, Schema } from 'effect'

import { CsvColumnMode } from './domain.js'

const usage = `Usage:
  ai-hero-team-stats list [options]
  ai-hero-team-stats export <teamId> [--format csv|json] [--column-mode percent|ratio|both] [--out <path>] [options]

Options:
  --base-url <url>     AI_HERO_BASE_URL or https://www.aihero.dev
  --token-file <path>  Read a token from a file instead of AI_HERO_TEAM_TELEMETRY_TOKEN
  -h, --help           Show this help

Exports default to CSV with percentage columns. Save reports securely.
`

export interface TeamStatsIO {
	env: Readonly<Record<string, string | undefined>>
	readFile: (path: string) => Promise<string>
	writeFile: (path: string, data: string) => Promise<void>
	fetch: (url: string, init: RequestInit) => Promise<Response>
	stdout: (data: string) => void
	stderr: (data: string) => void
}

function parse(args: readonly string[], env: TeamStatsIO['env']) {
	const { positionals, values } = parseArgs({
		args: [...args],
		allowPositionals: true,
		options: {
			'base-url': { type: 'string' },
			'token-file': { type: 'string' },
			format: { type: 'string' },
			'column-mode': { type: 'string' },
			out: { type: 'string' },
		},
	})
	const [command, teamId] = positionals
	const format = values.format ?? 'csv'
	const mode = values['column-mode'] ?? 'percent'
	const base = new URL(
		values['base-url'] ?? env.AI_HERO_BASE_URL ?? 'https://www.aihero.dev',
	)
	const local =
		base.protocol === 'http:' &&
		['localhost', '127.0.0.1'].includes(base.hostname)
	if (
		(!local && base.protocol !== 'https:') ||
		base.username ||
		base.password ||
		base.search ||
		base.hash
	)
		throw new Error('Invalid base URL')
	let url = base.href.replace(/\/+$/, '') + '/api/team-telemetry'
	if (
		command === 'list' &&
		positionals.length === 1 &&
		values.out === undefined &&
		values.format === undefined &&
		values['column-mode'] === undefined
	) {
		return { url, file: values['token-file'] }
	}
	if (
		command !== 'export' ||
		positionals.length !== 2 ||
		!teamId?.trim() ||
		teamId === '.' ||
		teamId === '..' ||
		(format !== 'csv' && format !== 'json') ||
		!Schema.is(CsvColumnMode)(mode) ||
		values.out === ''
	)
		throw new Error('Invalid export')
	url += `/${encodeURIComponent(teamId)}?format=${format}&columnMode=${mode}`
	return { url, file: values['token-file'], out: values.out }
}

export function runTeamStatsCli(args: readonly string[], io: TeamStatsIO) {
	if (args.some((arg) => arg === '--token' || arg.startsWith('--token='))) {
		io.stderr('Use --token-file or AI_HERO_TEAM_TELEMETRY_TOKEN.\n')
		return Promise.resolve(1)
	}
	if (args.includes('--help') || args.includes('-h')) {
		io.stdout(usage)
		return Promise.resolve(0)
	}
	return Effect.gen(function* () {
		const { url, file, out } = yield* Effect.try({
			try: () => parse(args, io.env),
			catch: () =>
				'Invalid arguments. Use HTTPS or a local loopback URL. See --help.',
		})
		const token = (
			file === undefined
				? io.env.AI_HERO_TEAM_TELEMETRY_TOKEN
				: yield* Effect.tryPromise({
						try: () => io.readFile(file),
						catch: () => 'Cannot read token file.',
					})
		)?.trim()
		if (!token || /\s/.test(token))
			return yield* Effect.fail(
				'Set AI_HERO_TEAM_TELEMETRY_TOKEN or use --token-file.',
			)
		const response = yield* Effect.tryPromise({
			try: () =>
				io.fetch(url, {
					method: 'GET',
					redirect: 'error',
					headers: {
						Authorization: `Bearer ${token}`,
						'X-AI-Hero-Surface': 'cli',
					},
				}),
			catch: () => 'Could not reach the team API.',
		})
		if (!response.ok)
			return yield* Effect.fail(`Team API returned HTTP ${response.status}.`)
		const data = yield* Effect.tryPromise({
			try: () => response.text(),
			catch: () => 'Could not read the report.',
		})
		if (data.includes(token))
			return yield* Effect.fail('Refusing to output a credential.')
		if (out)
			yield* Effect.tryPromise({
				try: () => io.writeFile(out, data),
				catch: () => 'Could not create the output file. Choose a new path.',
			})
		else io.stdout(data)
		return 0
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				io.stderr(error + '\n')
				return 1
			}),
		),
		Effect.runPromise,
	)
}
