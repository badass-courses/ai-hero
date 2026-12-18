import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { action, cartridge, composeCartridges, type Scope } from './composition'

const scopes = new Set<Scope>(['analytics:read', 'content:read'])
const input = z.strictObject({})
const read = action('aggregate-read', 'Totals', input, async () => 42)
const owner = cartridge({ total: read, future: read })
const picks = owner.pick({ renamed: 'total' })

describe('composition', () => {
	it('selects explicit leaf addresses and has no canonical or future aliases', async () => {
		const view = composeCartridges({ a: picks, b: picks }).forCaller(scopes)
		expect(view.list().map((t) => t.name)).toEqual(['a__renamed', 'b__renamed'])
		expect(await view.call('a__renamed', {})).toBe(42)
		for (const alias of [
			'a__total',
			'a__future',
			'total',
			'renamed',
			'toString',
		])
			await expect(view.call(alias, {})).rejects.toMatchObject({
				code: 'forbidden',
			})
	})
	it('rejects duplicates, reserved names, ambiguous segments and overlong addresses at composition', () => {
		expect(() => composeCartridges({ a: [...picks, ...picks] })).toThrow(
			/duplicate/,
		)
		for (const leaf of [
			'execute',
			'constructor',
			'abc__def',
			'NonSnake',
			'a'.repeat(62),
		])
			expect(() =>
				composeCartridges({ a: owner.pick({ [leaf]: 'total' }) }),
			).toThrow()
		expect(() => composeCartridges({ execute: picks })).toThrow(/reserved/)
	})
	it.each(['person-read', 'write', undefined] as const)(
		'rejects tier %s',
		(tier) => {
			const unsafe = { ...read, tier } as typeof read
			expect(() =>
				composeCartridges({ a: [{ leaf: 'bad', action: unsafe }] }),
			).toThrow(/unclassified/)
		},
	)
	it('checks every source before starting a join and prevents undeclared reads', async () => {
		const handler = vi.fn(async () => 42)
		const run = vi.fn(async (_input, port) => port('a__hidden', {}))
		const a = cartridge({
			secret: action('privileged-content-read', 'Secret', input, handler),
			join: action('aggregate-read', 'Join', input, run, ['a__secret']),
			hidden: action('aggregate-read', 'Other', input, handler),
		})
		const plan = composeCartridges({
			a: a.pick({ secret: 'secret', join: 'join', hidden: 'hidden' }),
		})
		const view = plan.forCaller(new Set(['analytics:read']))
		expect(view.list().map((t) => t.name)).toEqual(['a__hidden'])
		await expect(view.call('a__join', {})).rejects.toMatchObject({
			code: 'forbidden',
		})
		expect(run).not.toHaveBeenCalled()
		await expect(
			plan.forCaller(scopes).call('a__join', {}),
		).rejects.toMatchObject({ code: 'forbidden' })
		expect(handler).not.toHaveBeenCalled()
	})
})
