'use client'

import { useEffect } from 'react'

/**
 * The price card streams in after the browser tries to follow #buy.
 * On phones it also changes the height above #invoice. Keep an incoming
 * purchase link aligned only during that initial layout, never during reading.
 */
export function PurchaseAnchor({ page }: { page: 'course' | 'teams' }) {
	useEffect(() => {
		const hash = window.location.hash
		if (
			page === 'course'
				? hash !== '#buy'
				: !['#invoice', '#seats'].includes(hash)
		)
			return
		const target = document.getElementById(hash.slice(1))
		if (!target) return

		const events = [
			'pointerdown',
			'touchstart',
			'wheel',
			'keydown',
			'hashchange',
			'popstate',
		]
		const align = () => {
			if (window.location.hash !== hash) return
			const margin = parseFloat(getComputedStyle(target).scrollMarginTop) || 0
			if (Math.abs(target.getBoundingClientRect().top - margin) > 8) {
				target.scrollIntoView({ block: 'start', behavior: 'instant' })
			}
		}
		const observer = new ResizeObserver(align)
		const stop = () => {
			observer.disconnect()
			window.clearTimeout(timer)
			for (const event of events) window.removeEventListener(event, stop, true)
		}
		const timer = window.setTimeout(stop, 3000)
		for (const event of events)
			window.addEventListener(event, stop, { capture: true, passive: true })
		observer.observe(document.body)
		align()
		return stop
	}, [page])
	return null
}
