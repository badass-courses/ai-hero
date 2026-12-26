'use client'

import { useCallback, useRef } from 'react'
import { usePathname } from 'next/navigation'
import { useReportWebVitals } from 'next/web-vitals'
import { ID_PATH } from '@/lib/tidy-address'
import { reportWebVitalsWithPath } from 'next-axiom/dist/webVitals/webVitals'

type Metric = Parameters<typeof reportWebVitalsWithPath>[0] & {
	navigationURL?: string
}

const isAddress = /^([a-z][a-z\d+.-]*:|\/)/i
const site = /^([a-z][a-z\d+.-]*:)?\/\/[^/]*/i
const isGravatar = /[/.]gravatar\.com(:\d+)?$/i

/**
 * An address without its query and `#`, and without the id of an `ID_PATH`. The
 * path of a gravatar is a hash of somebody's email address.
 */
function cleanAddress(text: string) {
	if (!isAddress.test(text)) return text
	const [address = ''] = text.split(/[?#]/)
	const host = site.exec(address)?.[0] ?? ''
	if (isGravatar.test(host)) return host
	return host + address.slice(host.length).replace(ID_PATH, '/$1/removed')
}

/**
 * Tells our logs how fast a page was, like `AxiomWebVitals` of `next-axiom`
 * and through the same sender. That one sends the whole address the page was
 * opened with, which the browser remembers after `TIDY_ADDRESS_BOOTSTRAP` has
 * changed it. Every text is cleaned, so a field that a browser adds later is
 * clean too. Course Builder has the same in `@coursebuilder/next/web-vitals`.
 */
export function WebVitals() {
	const loaded = useRef(cleanAddress(usePathname() ?? ''))
	// A new function would report everything again, so this one never changes.
	const report = useCallback((metric: Metric) => {
		const clean: Metric = JSON.parse(
			JSON.stringify(metric, (_, value) =>
				typeof value === 'string' ? cleanAddress(value) : value,
			),
		)
		// Next measures a page again after a move inside the site, and the metric
		// says which page it is about.
		const page = clean.navigationURL?.replace(site, '')
		reportWebVitalsWithPath(clean, page ?? loaded.current)
	}, [])
	useReportWebVitals(report)
	return null
}
