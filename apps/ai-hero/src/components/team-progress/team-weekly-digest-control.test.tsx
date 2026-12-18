// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { SWRConfig } from 'swr'
import { afterEach, expect, it, vi } from 'vitest'

import { TeamWeeklyDigestControl } from './team-weekly-digest-control'

afterEach(() => {
	vi.unstubAllGlobals()
	document.documentElement.classList.remove('dark')
})

it.each(['light', 'dark'])(
	'updates only the selected team and confirms changes in %s mode',
	async (theme) => {
		document.documentElement.classList.toggle('dark', theme === 'dark')
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
		const writes: unknown[] = []
		let current = {
			teamId: 'pool',
			enabled: false,
			columnMode: 'percent',
			includeBom: false,
		}
		const request = vi.fn(async (url: string, init: RequestInit) => {
			expect(url).toBe('/api/team-telemetry/digest')
			if (init.method === 'PUT') {
				current = JSON.parse(String(init.body))
				writes.push(current)
				return Response.json({ ok: true })
			}
			return Response.json({
				ok: true,
				subscriptions: current.enabled ? [current] : [],
			})
		})
		vi.stubGlobal('fetch', request)
		const container = document.createElement('div')
		document.body.appendChild(container)
		const root = createRoot(container)
		try {
			await act(async () =>
				root.render(
					<SWRConfig value={{ provider: () => new Map() }}>
						<TeamWeeklyDigestControl teamId="pool" productName="Course" />
						<TeamWeeklyDigestControl teamId="other" productName="Other" />
					</SWRConfig>,
				),
			)
			expect(request).toHaveBeenCalledTimes(1)
			const [toggle, other] = container.querySelectorAll('input')
			if (!toggle || !other) throw new Error('Missing team controls')
			expect(toggle.checked).toBe(false)
			expect(container.querySelector('select')).toBeNull()
			await act(async () => toggle.click())
			expect(toggle.checked).toBe(true)
			expect(other.checked).toBe(false)
			const select = container.querySelector('select')
			if (!select) throw new Error('Missing column selector')
			expect(
				Array.from(select.options, (option) => option.textContent),
			).toEqual(['Percent', 'Ratio', 'Both'])
			await act(async () => {
				select.value = 'both'
				select.dispatchEvent(new Event('change', { bubbles: true }))
			})
			expect(select.value).toBe('both')
			await act(async () => toggle.click())
			expect(toggle.checked).toBe(false)
			expect(container.querySelector('[role=status]')?.textContent).toBe(
				'Weekly emails turned off.',
			)
			const enabled = {
				teamId: 'pool',
				enabled: true,
				columnMode: 'percent',
				includeBom: false,
			}
			expect(writes).toEqual([
				enabled,
				{ ...enabled, columnMode: 'both' },
				{ ...enabled, enabled: false, columnMode: 'both' },
			])
			request.mockResolvedValueOnce(new Response(null, { status: 400 }))
			await act(async () => toggle.click())
			expect(toggle.checked).toBe(false)
			expect(container.querySelector('[role=alert]')?.textContent).toContain(
				'Verify your account email',
			)
		} finally {
			await act(async () => root.unmount())
			container.remove()
		}
	},
)
