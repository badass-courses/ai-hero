import { Writable } from 'node:stream'
import 'next/dist/server/node-environment-baseline'
import * as React from 'react'
import type { ReactNode } from 'react'
import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external'
import { workUnitAsyncStorage } from 'next/dist/server/app-render/work-unit-async-storage.external'
import { ServerInsertedHTMLContext } from 'next/navigation'
import { renderToPipeableStream } from 'react-dom/server'
import { Configure, useHits } from 'react-instantsearch'
import { InstantSearchNext } from 'react-instantsearch-nextjs'
import { describe, expect, it, vi } from 'vitest'

import Search from '@/app/(search)/q/_components/search'
import { VideoSearch } from '@/app/(content)/videos/_components/video-search'

import { EndFailedServerSearch } from './end-failed-server-search'

vi.mock('@/utils/typesense-instantsearch-adapter', () => ({
	TYPESENSE_COLLECTION_NAME: 'content',
	typesenseInstantsearchAdapter: {
		searchClient: {
			search: () => Promise.reject(new Error('search is down')),
		},
	},
}))
vi.mock('nuqs', async (original) => ({
	...(await original<typeof import('nuqs')>()),
	useQueryState: () => [null, vi.fn()],
}))
vi.mock('@/trpc/react', () => ({
	api: { videos: { viewerStatus: { useQuery: () => ({}) } } },
}))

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
function render(content: ReactNode) {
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
							{content}
						</ServerInsertedHTMLContext.Provider>,
						{ onAllReady: () => pipe(sink), onError: reject },
					),
			),
		)
	})
}

const search = (find: () => Promise<unknown>, guarded: boolean) => (
	<InstantSearchNext
		indexName="content"
		searchClient={{ search: find } as never}
	>
		{guarded && <EndFailedServerSearch />}
		<Configure hitsPerPage={20} />
		<Titles />
	</InstantSearchNext>
)

describe('EndFailedServerSearch', () => {
	it('ends the render with the search error', async () => {
		const down = () => Promise.reject(new Error('search is down'))
		await expect(render(search(down, true))).rejects.toThrow(
			'Search failed: search is down',
		)
	})

	it('changes nothing when the search works', async () => {
		const up = vi.fn(() => Promise.resolve(results))
		const guarded = await render(search(up, true))
		expect(guarded).toContain('Agents 101')
		expect(up).toHaveBeenCalledTimes(1)
		expect(guarded).toBe(await render(search(up, false)))
	})
})

// Without it, these pages hang for as long as search is down.
it.each([
	['/q and /posts', <Search key="search" />],
	['/videos', <VideoSearch key="videos" />],
])(
	'the search on %s ends the render when search is down',
	async (_page, page) => {
		await expect(render(page)).rejects.toThrow('Search failed: search is down')
	},
)
