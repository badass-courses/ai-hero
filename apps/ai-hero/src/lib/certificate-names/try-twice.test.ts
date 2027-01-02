import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { tryTwice } from './try-twice'

const limit = new AbortController()
beforeEach(() => {
	vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal)
})
afterEach(() => {
	vi.restoreAllMocks()
})

it('asks once when that works', async () => {
	const get = vi.fn(async () => 'font')
	await expect(tryTwice(get)).resolves.toBe('font')
	expect(get).toHaveBeenCalledTimes(1)
})

it('asks once more after a failure, and no more than that', async () => {
	const get = vi.fn()
	get
		.mockRejectedValueOnce(new Error('ETIMEDOUT'))
		.mockResolvedValueOnce('font')
	await expect(tryTwice(get)).resolves.toBe('font')

	get.mockReset().mockRejectedValue(new Error('ETIMEDOUT'))
	await expect(tryTwice(get)).rejects.toThrow('ETIMEDOUT')
	expect(get).toHaveBeenCalledTimes(2)
})

it('gives both tries ten seconds together', async () => {
	const get = vi.fn().mockRejectedValue(new Error('ETIMEDOUT'))
	await expect(tryTwice(get)).rejects.toThrow('ETIMEDOUT')
	expect(get.mock.calls).toEqual([[limit.signal], [limit.signal]])
	expect(AbortSignal.timeout).toHaveBeenCalledTimes(1)
	expect(AbortSignal.timeout).toHaveBeenCalledWith(10_000)

	limit.abort()
	get.mockClear()
	await expect(tryTwice(get)).rejects.toThrow('ETIMEDOUT')
	expect(get).toHaveBeenCalledTimes(1)
})
