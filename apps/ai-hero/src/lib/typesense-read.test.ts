import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { warn, keys, clients } = vi.hoisted(() => ({
	warn: vi.fn(),
	keys: [] as string[],
	clients: [] as Record<string, unknown>[],
}))

vi.mock('@/server/logger', () => ({ log: { warn } }))
vi.mock('typesense', () => ({
	default: {
		Client: class {
			constructor(options: { apiKey: string }) {
				keys.push(options.apiKey)
				clients.push(options)
			}
		},
	},
}))

import { isTypesenseReadConfigured, readFromTypesense } from './typesense-read'

const refused = (httpStatus: number) =>
	Object.assign(new Error('refused'), { httpStatus })

beforeEach(() => {
	keys.length = 0
	clients.length = 0
	warn.mockReset()
	vi.stubEnv('NEXT_PUBLIC_TYPESENSE_HOST', 'search.example.test')
	vi.stubEnv('TYPESENSE_WRITE_API_KEY', 'made-up-write')
	vi.stubEnv('TYPESENSE_READ_API_KEY', 'made-up-read')
})
afterEach(() => {
	vi.unstubAllEnvs()
})

it('reads with the read-only key when it is set', async () => {
	await expect(readFromTypesense(async () => 'hits')).resolves.toBe('hits')
	expect(keys).toEqual(['made-up-read'])
})

it('reads with the write key when no read-only key is set', async () => {
	vi.stubEnv('TYPESENSE_READ_API_KEY', '')
	expect(isTypesenseReadConfigured()).toBe(true)
	await expect(readFromTypesense(async () => 'hits')).resolves.toBe('hits')
	expect(keys).toEqual(['made-up-write'])
})

it.each([401, 403])(
	'keeps search working when the read-only key is refused with %i',
	async (httpStatus) => {
		const read = vi
			.fn()
			.mockRejectedValueOnce(refused(httpStatus))
			.mockResolvedValueOnce('hits')
		await expect(readFromTypesense(read)).resolves.toBe('hits')
		expect(keys).toEqual(['made-up-read', 'made-up-write'])
		expect(warn).toHaveBeenCalledWith('typesense.read.key-refused', {
			httpStatus,
		})
	},
)

it('keeps search working when Node will not send the read-only key', async () => {
	const unsendable = Object.assign(new TypeError('Invalid character'), {
		code: 'ERR_INVALID_CHAR',
	})
	const read = vi
		.fn()
		.mockRejectedValueOnce(unsendable)
		.mockResolvedValueOnce('hits')
	await expect(readFromTypesense(read)).resolves.toBe('hits')
	expect(keys).toEqual(['made-up-read', 'made-up-write'])
	expect(warn).toHaveBeenCalledWith('typesense.read.key-refused', {
		code: 'ERR_INVALID_CHAR',
	})
})

it.each(['\n', '\r\n', ' ', '\t'])(
	'reads with a key pasted with %j around it',
	async (space) => {
		vi.stubEnv('TYPESENSE_READ_API_KEY', `${space}made-up-read${space}`)
		vi.stubEnv('TYPESENSE_WRITE_API_KEY', `made-up-write${space}`)
		await expect(
			readFromTypesense(vi.fn().mockRejectedValue(refused(401))),
		).rejects.toThrow('refused')
		expect(keys).toEqual(['made-up-read', 'made-up-write'])
	},
)

it('treats a blank read-only key as not set', async () => {
	vi.stubEnv('TYPESENSE_READ_API_KEY', ' \n')
	await readFromTypesense(async () => 'hits')
	expect(keys).toEqual(['made-up-write'])
	vi.stubEnv('TYPESENSE_WRITE_API_KEY', ' ')
	expect(isTypesenseReadConfigured()).toBe(false)
})

it.each([400, 404, 500])(
	'passes on a %i without a second try',
	async (httpStatus) => {
		const read = vi.fn().mockRejectedValue(refused(httpStatus))
		await expect(readFromTypesense(read)).rejects.toThrow('refused')
		expect(read).toHaveBeenCalledOnce()
		expect(warn).not.toHaveBeenCalled()
	},
)

it('passes on the failure when the write key fails too', async () => {
	const read = vi
		.fn()
		.mockRejectedValueOnce(refused(401))
		.mockRejectedValueOnce(new Error('search is down'))
	await expect(readFromTypesense(read)).rejects.toThrow('search is down')
	expect(read).toHaveBeenCalledTimes(2)
})

it('connects over https and gives up in the time it was given', async () => {
	await readFromTypesense(async () => 'hits')
	await readFromTypesense(async () => 'hits', { connectionTimeoutSeconds: 2 })
	const nodes = [{ host: 'search.example.test', port: 443, protocol: 'https' }]
	expect(clients).toEqual([
		{ apiKey: 'made-up-read', nodes, connectionTimeoutSeconds: 5 },
		{ apiKey: 'made-up-read', nodes, connectionTimeoutSeconds: 2 },
	])
})

it('passes on a refused write key without a second try', async () => {
	vi.stubEnv('TYPESENSE_READ_API_KEY', '')
	const read = vi.fn().mockRejectedValue(refused(401))
	await expect(readFromTypesense(read)).rejects.toThrow('refused')
	expect(read).toHaveBeenCalledOnce()
})

it('is not configured without a host or any key', async () => {
	vi.stubEnv('TYPESENSE_READ_API_KEY', '')
	vi.stubEnv('TYPESENSE_WRITE_API_KEY', '')
	expect(isTypesenseReadConfigured()).toBe(false)
	await expect(readFromTypesense(async () => 'hits')).rejects.toThrow(
		'Typesense is not configured',
	)
	vi.stubEnv('TYPESENSE_READ_API_KEY', 'made-up-read')
	expect(isTypesenseReadConfigured()).toBe(true)
	vi.stubEnv('NEXT_PUBLIC_TYPESENSE_HOST', '')
	expect(isTypesenseReadConfigured()).toBe(false)
})
