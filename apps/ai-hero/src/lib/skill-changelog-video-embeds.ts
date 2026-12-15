import { sanitizeMdxSource } from '@/utils/sanitize-mdx-source'
import { createProcessor } from '@mdx-js/mdx'
import remarkGfm from 'remark-gfm'

const parser = createProcessor({ remarkPlugins: [remarkGfm] })

function isVideoName(name: unknown) {
	return name === 'Video' || name === 'ProjectVideo'
}

function hasVideoComponent(node: unknown): boolean {
	if (!node || typeof node !== 'object') return false
	if (Array.isArray(node)) return node.some(hasVideoComponent)
	if ('type' in node && 'name' in node) {
		// JSX in a Markdown paragraph is MDX; JSX inside an expression is ESTree.
		if (
			(node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') &&
			isVideoName(node.name)
		) return true
		if (
			node.type === 'JSXOpeningElement' &&
			node.name && typeof node.name === 'object' &&
			'type' in node.name && node.name.type === 'JSXIdentifier' &&
			'name' in node.name && isVideoName(node.name.name)
		) return true
	}
	return Object.values(node).some(hasVideoComponent)
}

/** Check for video components without evaluating the submitted MDX. */
export function inspectChangelogVideoEmbeds(
	body: string,
): 'video' | 'none' | 'invalid' {
	try {
		return hasVideoComponent(parser.parse(sanitizeMdxSource(body)))
			? 'video'
			: 'none'
	} catch {
		return 'invalid'
	}
}
