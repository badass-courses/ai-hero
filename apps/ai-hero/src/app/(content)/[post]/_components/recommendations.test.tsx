import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

import Recommendations from './recommendations'

vi.mock('@/lib/progress', () => ({ setProgressForResource: vi.fn() }))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: null }) }))
vi.mock('./progress-provider', () => ({
	useProgress: () => ({ progress: null, addLessonProgress: vi.fn() }),
}))
vi.mock('@/trpc/react', () => ({
	api: {
		typesense: {
			getNearestNeighbor: {
				useQuery: () => ({
					status: 'success',
					data: {
						id: 'post_next',
						title: 'Next post',
						slug: 'next-post',
						type: 'post',
					},
				}),
			},
		},
	},
}))

it('renders the recommendation title and link from card metadata alone', () => {
	const markup = renderToStaticMarkup(
		<Recommendations postId="post_seed" hideLoginPrompt />,
	)
	expect(markup).toContain('Next post')
	expect(markup).toContain('href="/next-post"')
})
