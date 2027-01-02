import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { failedWith, FinalError, keepTrying } from './keep-trying'

let limit: AbortController
beforeEach(() => {
	vi.useFakeTimers()
	limit = new AbortController()
	vi.spyOn(AbortSignal, 'timeout').mockImplementation((time) => {
		setTimeout(() => limit.abort(), time)
		return limit.signal
	})
})
afterEach(() => {
	vi.restoreAllMocks()
	vi.useRealTimers()
})

it('asks once when that works', async () => {
	const get = vi.fn(async () => 'font')
	await expect(keepTrying(get)).resolves.toBe('font')
	expect(get.mock.calls).toEqual([[limit.signal]])
})

it('asks again after longer and longer pauses, until it works', async () => {
	const start = Date.now()
	const asked: number[] = []
	const result = keepTrying(async () => {
		asked.push(Date.now() - start)
		if (asked.length < 7) throw new Error('ETIMEDOUT')
		return 'font'
	})
	await vi.advanceTimersByTimeAsync(4500)
	expect(asked).toEqual([0, 100, 300, 700, 1500, 2500, 3500])
	await expect(result).resolves.toBe('font')
})

it('stops after ten seconds for all tries together', async () => {
	const get = vi.fn().mockRejectedValue(new Error('ETIMEDOUT'))
	const result = expect(keepTrying(get)).rejects.toThrow('ETIMEDOUT')
	await vi.advanceTimersByTimeAsync(9900)
	const before = get.mock.calls.length
	expect(before).toBeGreaterThan(10)
	await vi.advanceTimersByTimeAsync(60_000)
	await result
	expect(get).toHaveBeenCalledTimes(before)
	expect(AbortSignal.timeout).toHaveBeenCalledTimes(1)
	expect(AbortSignal.timeout).toHaveBeenCalledWith(10_000)
})

it('stops at once when a try is cut off by the time limit', async () => {
	const get = vi.fn(async () => {
		limit.abort()
		throw new Error('TimeoutError')
	})
	await expect(keepTrying(get)).rejects.toThrow('TimeoutError')
	expect(get).toHaveBeenCalledTimes(1)
})

it('stops at once when asking again can not help', async () => {
	const get = vi.fn().mockRejectedValue(failedWith(404, 'Not found'))
	await expect(keepTrying(get)).rejects.toThrow('Not found')
	expect(get).toHaveBeenCalledTimes(1)
})

it.each([
	[400, true],
	[404, true],
	[200, true],
	[429, false],
	[500, false],
	[503, false],
])('takes an answer %s as final: %s', (status, final) => {
	expect(failedWith(status, '') instanceof FinalError).toBe(final)
})
