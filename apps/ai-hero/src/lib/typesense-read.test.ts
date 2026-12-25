import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { warn, keys } = vi.hoisted(() => ({
	warn: vi.fn(),
	keys: [] as string[],
}))

vi.mock('@/server/logger', () => ({ log: { warn } }))
vi.mock('typesense', () => ({
	default: {
		Client: class {
			constructor({ apiKey }: { apiKey: string }) {
				keys.push(apiKey)
			}
		},
	},
}))

import { isTypesenseReadConfigured, readFromTypesense } from './typesense-read'

const refused = (httpStatus: number) =>
	Object.assign(new Error('refused'), { httpStatus })

beforeEach(() => {
	keys.length = 0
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

it('passes on any other failure without a second try', async () => {
	const read = vi.fn().mockRejectedValue(refused(400))
	await expect(readFromTypesense(read)).rejects.toThrow('refused')
	expect(read).toHaveBeenCalledOnce()
	expect(warn).not.toHaveBeenCalled()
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
