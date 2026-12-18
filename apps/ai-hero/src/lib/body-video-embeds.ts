import { sanitizeMdxSource } from '@/utils/sanitize-mdx-source'
import { createProcessor } from '@mdx-js/mdx'
import remarkGfm from 'remark-gfm'

const parser = createProcessor({ remarkPlugins: [remarkGfm] })

export type BodyVideoEmbeds =
	| { kind: 'none' }
	| { kind: 'unresolved' }
	| { kind: 'video'; ids: ReadonlySet<string> }

function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined
}

function videoName(name: unknown) {
	return name === 'Video' || name === 'ProjectVideo'
}

function staticText(value: unknown): unknown {
	if (typeof value === 'string') return value
	const expression = record(value)
	if (expression?.type === 'Literal') return expression.value
	if (
		expression?.type === 'TemplateLiteral' &&
		Array.isArray(expression.expressions) &&
		expression.expressions.length === 0 &&
		Array.isArray(expression.quasis)
	) {
		return record(record(expression.quasis[0])?.value)?.cooked
	}
}

function embedId(attributes: unknown, jsx: boolean): string | undefined {
	if (!Array.isArray(attributes)) return
	let id: string | undefined
	for (const attr of attributes) {
		const attribute = record(attr)
		// Do not authorize a prop if a spread or duplicate can supply its value.
		if (attribute?.type !== (jsx ? 'JSXAttribute' : 'mdxJsxAttribute')) return
		const name = jsx ? record(attribute.name)?.name : attribute.name
		if (name !== 'resourceId') continue
		if (id !== undefined) return
		let value: unknown = attribute.value
		const expression = record(value)
		if (expression?.type === 'JSXExpressionContainer') {
			value = expression.expression
		} else if (expression?.type === 'mdxJsxAttributeValueExpression') {
			const statements = record(record(expression.data)?.estree)?.body
			value = Array.isArray(statements)
				? record(statements[0])?.expression
				: undefined
		}
		const text = staticText(value)
		if (typeof text !== 'string' || !text.trim()) return
		id = text
	}
	return id
}

/** Inspect the renderer's resource-backed components without evaluating MDX. */
export function inspectBodyVideoEmbeds(body: string): BodyVideoEmbeds {
	const source = sanitizeMdxSource(body)
	let tree: unknown
	try {
		tree = parser.parse(source)
	} catch {
		// Plain Markdown may not parse as MDX. Only refuse a body with a
		// video tag we cannot safely inspect.
		return /<\/?(?:Video|ProjectVideo)(?![\w.:-])/.test(source)
			? { kind: 'unresolved' }
			: { kind: 'none' }
	}

	const ids = new Set<string>()
	const pending: unknown[] = [tree]
	while (pending.length) {
		const value = pending.pop()
		if (Array.isArray(value)) {
			for (const item of value) pending.push(item)
			continue
		}
		const node = record(value)
		if (!node) continue

		// Markdown JSX is MDX; JSX in an expression is ESTree.
		const mdx =
			node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement'
		const name = record(node.name)
		const jsx =
			node.type === 'JSXOpeningElement' && name?.type === 'JSXIdentifier'
		if ((mdx && videoName(node.name)) || (jsx && videoName(name?.name))) {
			const id = embedId(node.attributes, jsx)
			if (id === undefined) return { kind: 'unresolved' }
			ids.add(id)
		}
		for (const child of Object.values(node)) pending.push(child)
	}
	return ids.size ? { kind: 'video', ids } : { kind: 'none' }
}
