import { Writable } from 'node:stream'
import 'next/dist/server/node-environment-baseline'
import * as React from 'react'
import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external'
import { workUnitAsyncStorage } from 'next/dist/server/app-render/work-unit-async-storage.external'
import { ServerInsertedHTMLContext } from 'next/navigation'
import { renderToPipeableStream } from 'react-dom/server'
import { Configure, useHits } from 'react-instantsearch'
import { InstantSearchNext } from 'react-instantsearch-nextjs'
import { describe, expect, it, vi } from 'vitest'

import { EndFailedServerSearch } from './end-failed-server-search'

function Titles() {
	const { items } = useHits<{ title: string }>()
	return <p>{items.map((item) => item.title).join(', ')}</p>
}

const results = {
	results: [
		{
			index: 'content',
			hits: [{ objectID: 'a', title: 'Agents 101' }],
			nbHits: 1,
			nbPages: 1,
			page: 0,
			hitsPerPage: 20,
			processingTimeMS: 1,
			query: '',
			params: '',
			exhaustiveNbHits: true,
		},
	],
}

/** Resolves with the finished HTML, or rejects with the first render error. */
function render(search: () => Promise<unknown>, guarded: boolean) {
	return new Promise<string>((resolve, reject) => {
		let html = ''
		const sink = new Writable({
			write(chunk, _encoding, done) {
				html += String(chunk)
				done()
			},
			final(done) {
				resolve(html)
				done()
			},
		})
		// InstantSearchNext reads headers and search params, which need a page.
		const page = { route: '/q', forceStatic: true } as never
		const { pipe } = workAsyncStorage.run(page, () =>
			workUnitAsyncStorage.run(
				{ type: 'request', phase: 'render' } as never,
				() =>
					renderToPipeableStream(
						<ServerInsertedHTMLContext.Provider value={() => undefined}>
							<InstantSearchNext
								indexName="content"
								searchClient={{ search } as never}
							>
								{guarded && <EndFailedServerSearch />}
								<Configure hitsPerPage={20} />
								<Titles />
							</InstantSearchNext>
						</ServerInsertedHTMLContext.Provider>,
						{ onAllReady: () => pipe(sink), onError: reject },
					),
			),
		)
	})
}

describe('EndFailedServerSearch', () => {
	it('ends the render with the search error', async () => {
		const down = () => Promise.reject(new Error('search is down'))
		await expect(render(down, true)).rejects.toThrow(
			'Search failed: search is down',
		)
	})

	it('changes nothing when the search works', async () => {
		const up = vi.fn(() => Promise.resolve(results))
		const guarded = await render(up, true)
		expect(guarded).toContain('Agents 101')
		expect(up).toHaveBeenCalledTimes(1)
		expect(guarded).toBe(await render(up, false))
	})
})
