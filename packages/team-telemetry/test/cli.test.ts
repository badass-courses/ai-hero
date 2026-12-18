import { describe, expect, it, vi } from 'vitest'

import { runTeamStatsCli } from '../src/cli.js'

const token = 'synthetic-secret'
function fixture(data = '{"teams":[]}') {
	return {
		env: {
			AI_HERO_TEAM_TELEMETRY_TOKEN: token,
			AI_HERO_BASE_URL: 'https://example.test/',
		},
		fetch: vi.fn(
			async (_url: string, _init: RequestInit) => new Response(data),
		),
		readFile: vi.fn(async () => '  file-secret\n'),
		writeFile: vi.fn(async () => {}),
		stdout: vi.fn(),
		stderr: vi.fn(),
	}
}

describe('ai-hero-team-stats', () => {
	it('lists teams with environment credentials and CLI attribution', async () => {
		const io = fixture()
		expect(await runTeamStatsCli(['list'], io)).toBe(0)
		expect(io.fetch).toHaveBeenCalledWith(
			'https://example.test/api/team-telemetry',
			{
				method: 'GET',
				redirect: 'error',
				headers: {
					Authorization: 'Bearer ' + token,
					'X-AI-Hero-Surface': 'cli',
				},
			},
		)
		expect(io.stdout).toHaveBeenCalledWith('{"teams":[]}')
	})

	it('exports CSV to a file without printing it and prefers a trimmed token file', async () => {
		const data = 'email\r\nseat@example.test\r\n'
		const io = fixture(data)
		expect(
			await runTeamStatsCli(
				[
					'export',
					'a/b',
					'--token-file',
					'key',
					'--out',
					'report.csv',
					'--base-url',
					'http://127.0.0.1:3000',
					'--column-mode',
					'both',
					'--format',
					'csv',
				],
				io,
			),
		).toBe(0)
		expect(io.readFile).toHaveBeenCalledWith('key')
		expect(io.fetch).toHaveBeenCalledWith(
			'http://127.0.0.1:3000/api/team-telemetry/a%2Fb?format=csv&columnMode=both',
			expect.objectContaining({
				headers: expect.objectContaining({
					Authorization: 'Bearer file-secret',
				}),
			}),
		)
		expect(io.writeFile).toHaveBeenCalledWith('report.csv', data)
		expect(io.stdout).not.toHaveBeenCalled()
	})

	it('writes JSON exports to stdout', async () => {
		const io = fixture('{"rows":[]}')
		expect(
			await runTeamStatsCli(
				[
					'export',
					'pool',
					'--format',
					'json',
					'--base-url',
					'http://localhost',
				],
				io,
			),
		).toBe(0)
		expect(io.fetch.mock.calls[0]?.[0]).toBe(
			'http://localhost/api/team-telemetry/pool?format=json&columnMode=percent',
		)
		expect(io.stdout).toHaveBeenCalledWith('{"rows":[]}')
	})

	it.each([
		['list', '--base-url', 'http://example.test'],
		['list', '--base-url', 'http://localhost.example.test'],
		['list', '--base-url', 'ftp://127.0.0.1'],
		['list', '--token', token],
		['list', '--token=' + token],
		['export', 'pool', '--format', 'xml'],
		['export', 'pool', '--column-mode', 'unknown'],
		['export', '..'],
		['export'],
	])('rejects unsafe or invalid arguments: %s', async (...args) => {
		const io = fixture()
		expect(await runTeamStatsCli(args, io)).toBe(1)
		expect(io.fetch).not.toHaveBeenCalled()
		expect(JSON.stringify(io.stderr.mock.calls)).not.toContain(token)
	})

	it('prints help without a token and explains missing credentials', async () => {
		const io = fixture()
		io.env.AI_HERO_TEAM_TELEMETRY_TOKEN = ''
		expect(await runTeamStatsCli(['--help'], io)).toBe(0)
		expect(await runTeamStatsCli(['list'], io)).toBe(1)
		expect(io.stderr).toHaveBeenCalledWith(
			expect.stringContaining('AI_HERO_TEAM_TELEMETRY_TOKEN'),
		)
		expect(io.fetch).not.toHaveBeenCalled()
	})

	it('does not echo a reflected credential or a server error', async () => {
		const io = fixture(token)
		io.fetch
			.mockResolvedValueOnce(new Response(token, { status: 401 }))
			.mockRejectedValueOnce(new Error(token))
		for (let i = 0; i < 3; i++)
			expect(await runTeamStatsCli(['list'], io)).toBe(1)
		expect(io.stdout).not.toHaveBeenCalled()
		expect(JSON.stringify(io.stderr.mock.calls)).not.toContain(token)
	})
})
