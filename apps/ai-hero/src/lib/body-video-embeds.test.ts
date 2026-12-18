import { describe, expect, it } from 'vitest'

import { inspectBodyVideoEmbeds } from './body-video-embeds'

describe('changelog video embed inspection', () => {
	it('collects unique IDs from block, inline, and expression JSX', () => {
		const mdx = [
			'<Video resourceId="fixture-a" />',
			'See <ProjectVideo resourceId={"fixture-b"} /> for details.',
			'{<Video resourceId="fixture-c" />}',
			'<Video resourceId={`fixture-a`} />',
		].join('\n\n')
		expect(inspectBodyVideoEmbeds(mdx)).toEqual({
			kind: 'video',
			ids: new Set(['fixture-a', 'fixture-b', 'fixture-c']),
		})
	})

	it('ignores code samples and comments', () => {
		const mdx =
			'```mdx\n<Video resourceId="example" />\n```\n\n<!-- <ProjectVideo /> -->'
		expect(inspectBodyVideoEmbeds(mdx)).toEqual({ kind: 'none' })
	})

	it.each([
		'<Video />',
		'<Video resourceId=" " />',
		'<Video resourceId={123} />',
		'<ProjectVideo resourceId={undefined} />',
	])('refuses to infer an ID from %s', (mdx) => {
		expect(inspectBodyVideoEmbeds(mdx)).toEqual({ kind: 'unresolved' })
	})

	it('allows unparseable Markdown unless it contains a video tag', () => {
		expect(inspectBodyVideoEmbeds('Markdown with <placeholder')).toEqual({ kind: 'none' })
		expect(inspectBodyVideoEmbeds('<Video')).toEqual({ kind: 'unresolved' })
	})
})
