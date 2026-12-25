import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { inspect, promisify } from 'node:util'
import { serializeError } from '@/server/logger-utils'
import axios, { type AxiosStatic } from 'axios'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const KEY = 'made-up-key-7f3a'
const COOKIE = 'made-up-session-91c2'

const require = createRequire(import.meta.url)
const axiosCjsPath = require.resolve('axios')
const adapterRequire = createRequire(
	require.resolve('typesense-instantsearch-adapter'),
)
// What Inngest stores for a failed step. The package doesn't export it.
const { serializeError: inngestSerializeError } = require(
	path.join(path.dirname(require.resolve('inngest')), 'helpers/errors.js'),
)
const nodeBuilds: [string, AxiosStatic][] = [
	['the module build', axios],
	['the Node build', require(axiosCjsPath)],
]
// Every build of axios the package lets an app load.
const builds: [string, AxiosStatic][] = [
	...nodeBuilds,
	[
		'the browser build',
		require(path.join(axiosCjsPath, '../../browser/axios.cjs')),
	],
]

let server: http.Server
let origin: string

beforeAll(async () => {
	server = http.createServer((request, response) => {
		if (request.url?.startsWith('/drop')) return void request.socket.destroy()
		if (request.url?.startsWith('/slow')) return
		response.writeHead(500, {
			'content-type': 'application/json',
			'set-cookie': `session=${COOKIE}`,
		})
		response.end(JSON.stringify({ message: 'upstream said no' }))
	})
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
	server.closeAllConnections()
	await new Promise((done) => server.close(done))
})

const caught = async (promise: Promise<unknown>) => {
	try {
		await promise
	} catch (error) {
		return error as any
	}
	throw new Error('The request should have failed')
}

/** Every way the app, Inngest or Node turns an error into text. */
function everyPrint(error: Error): string {
	const wrapped = new Error('wrapped', { cause: error })
	return [error, wrapped]
		.flatMap((value) => [
			inspect(value),
			inspect(value, { depth: Infinity }),
			String(value),
			value.stack ?? '',
			JSON.stringify(value),
			JSON.stringify({ error: value }),
			JSON.stringify({ ...value }),
			JSON.stringify(value, Object.getOwnPropertyNames(value)),
			JSON.stringify(serializeError(value)),
			JSON.stringify(inngestSerializeError(value)),
		])
		.join('\n')
}

function expectNothingPrivate(printed: string) {
	expect(printed).not.toContain(KEY)
	expect(printed).not.toContain(COOKIE)
}

describe.each(nodeBuilds)('a failed request from %s', (_name, client) => {
	it.each([
		['an error answer', '/', 5000, 'Request failed with status code 500'],
		['a dropped connection', '/drop', 5000, 'socket hang up'],
		['no answer in time', '/slow', 100, 'timeout of 100ms exceeded'],
	])('prints no request for %s', async (_kind, url, timeout, message) => {
		const error = await caught(
			client.create().get(origin + url, {
				headers: { 'X-Api-Key': KEY },
				timeout,
			}),
		)

		expect(error.message).toBe(message)
		expect(error.config.headers['X-Api-Key']).toBe(KEY)
		expectNothingPrivate(everyPrint(error))
	})

	it('prints no request for text that has no address form', async () => {
		const error = await caught(
			client.get(origin, {
				headers: { 'X-Api-Key': KEY },
				params: { q: 'half a character \ud800', key: KEY },
			}),
		)

		expect(error.message).toBe('URI malformed')
		expect(error.config.headers['X-Api-Key']).toBe(KEY)
		expect(error.url).toBe(origin)
		expectNothingPrivate(everyPrint(error))
	})

	it('still gives code the status, the answer and the request', async () => {
		const error = await caught(
			client.get(origin, { headers: { 'X-Api-Key': KEY } }),
		)

		expect(client.isAxiosError(error)).toBe(true)
		expect(error.response.status).toBe(500)
		expect(error.response.data).toEqual({ message: 'upstream said no' })
		expect(error.config.url).toBe(origin)
		expect(error.request).toBeDefined()
		// Interceptors replace these, so they have to stay writable.
		error.config = { url: 'replaced' }
		expect(error.config.url).toBe('replaced')
	})
})

it.each(builds)(
	'prints no request for a copied or cancelled error from %s',
	(_name, client) => {
		const { AxiosError, CanceledError } = client as any
		const config = { headers: { 'X-Api-Key': KEY } }
		const first = new AxiosError('first', 'ERR', config, config, {
			status: 500,
			config,
		})
		const copy = AxiosError.from(first)
		const cancelled = new CanceledError('stopped', config, config)

		expect(copy.config).toBe(config)
		expect(copy.status).toBe(500)
		expect(cancelled.config).toBe(config)
		expectNothingPrivate(everyPrint(copy))
		expectNothingPrivate(everyPrint(cancelled))
	},
)

/** Runs a script in its own process and returns all it printed as it crashed. */
async function printedByCrash(script: string, ...args: string[]) {
	const crash = await caught(
		promisify(execFile)(process.execPath, ['-e', script, ...args]),
	)
	return `${crash.stdout}\n${crash.stderr}`
}

it('prints no request when nothing catches the error', async () => {
	const printed = await printedByCrash(
		`const [, axiosPath, url, key] = process.argv
		require(axiosPath).get(url, { headers: { 'X-Api-Key': key } })`,
		axiosCjsPath,
		origin,
		KEY,
	)

	expect(printed).toContain('Request failed with status code 500')
	expectNothingPrivate(printed)
})

it.each([
	['the server client', require],
	['the client the search pages use', adapterRequire],
])('prints no request when a search fails in %s', async (_name, from) => {
	const { hostname, port } = new URL(origin)
	const printed = await printedByCrash(
		`const [, typesensePath, host, port, apiKey] = process.argv
		const { Client } = require(typesensePath)
		const client = new Client({
			nodes: [{ host, port, protocol: 'http', path: '/drop' }],
			apiKey,
			numRetries: 1,
			retryIntervalSeconds: 0.01,
			logLevel: 'debug',
		})
		client.collections('content').documents().search({ q: 'a', query_by: 'b' })
			.catch((error) => {
				if (!JSON.stringify(error.config.headers).includes(apiKey))
					throw new Error('the search sent no key')
				console.log('caught', error)
				throw new Error('search failed', { cause: error })
			})`,
		from.resolve('typesense'),
		hostname,
		port,
		KEY,
	)

	expect(printed).toMatch(/caught (Axios)?Error: socket hang up/)
	expect(printed).toContain('Error: search failed')
	expectNothingPrivate(printed)
})

it('covers every axios version the repo installs', () => {
	const lockfile = readFileSync(
		path.join(__dirname, '../../../../pnpm-lock.yaml'),
		'utf8',
	)
	const installed = lockfile
		.slice(lockfile.indexOf('\nsnapshots:'))
		.match(/^ {2}axios@.*$/gm)

	expect(installed).not.toBeNull()
	for (const entry of installed!) expect(entry).toContain('patch_hash=')
})
