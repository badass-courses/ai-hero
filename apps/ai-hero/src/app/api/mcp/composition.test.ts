import { cartridge, composeCartridges } from '@rat-stack/capability/compose'
import { toToolkit } from '@rat-stack/capability/toolkit'
import { Schema as S } from 'effect'
import { describe, expect, it } from 'vitest'
import { read, surfaces } from './reads'

const total = read(
	'analytics',
	'total',
	'Total',
	S.Struct({}),
	S.Int,
	async () => 42,
)
const future = read(
	'analytics',
	'future',
	'Future',
	S.Struct({}),
	S.Int,
	async () => 43,
)
const owner = cartridge([total, future])
const picks = owner.pick({ renamed: 'total' }, surfaces)

describe('upstream composition', () => {
	it('preserves identity and omits canonical, future, RPC and code-mode aliases', () => {
		const view = composeCartridges({ a: picks, b: picks })
		expect(view.mcp.entries.map((t) => t.name)).toEqual([
			'a__renamed',
			'b__renamed',
		])
		expect(view.http.entries.map((t) => t.name)).toEqual([
			'a__renamed',
			'b__renamed',
		])
		expect(view.mcp.entries[0]?.capability).toBe(total)
		expect(view.rpc.entries).toEqual([])
		expect(view.codeMode.entries).toEqual([])
	})
	it('rejects collisions, ambiguous owners, reserved and invalid segments', () => {
		const { mcp } = composeCartridges({ a: picks })
		expect(() => toToolkit([...mcp.entries, ...mcp.entries])).toThrow(
			/duplicate/i,
		)
		const same = owner.pick(
			{ one: { action: 'total', httpPath: '/same' } },
			surfaces,
		)
		expect(() => composeCartridges({ a: same, b: same })).toThrow(/overlap/i)
		expect(() =>
			composeCartridges({
				a: cartridge([total, total]).pick({ one: 'total' }, surfaces),
			}),
		).toThrow(/ambiguous/)
		for (const leaf of [
			'execute',
			'search',
			'constructor',
			'abc__def',
			'NonSnake',
			'a'.repeat(62),
		])
			expect(() =>
				composeCartridges({ a: owner.pick({ [leaf]: 'total' }, surfaces) }),
			).toThrow()
		expect(() => composeCartridges({ execute: picks })).toThrow(/reserved/i)
	})
})
