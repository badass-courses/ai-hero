/**
 * Renders unbound names and member paths (e.g. `{course}` and
 * `{input.courseTitle}`) as literal text. An unbound name would otherwise
 * throw at render time, past the compiler's escaped-markdown fallback.
 * Bare names supplied in scope stay expressions for the static guard to check.
 */

type TreeNode = {
	type: string
	value?: string
	children?: TreeNode[]
}

const BARE_NAME = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/

function literal(node: TreeNode): TreeNode {
	const text: TreeNode = { type: 'text', value: `{${node.value}}` }
	return node.type === 'mdxFlowExpression'
		? { type: 'paragraph', children: [text] }
		: text
}

export function remarkLiteralPlaceholders(
	options: { allowedIdentifiers?: readonly string[] } = {},
) {
	const allowed = new Set(options.allowedIdentifiers ?? [])
	const isPlaceholder = (node: TreeNode): boolean => {
		if (
			node.type !== 'mdxTextExpression' &&
			node.type !== 'mdxFlowExpression'
		) {
			return false
		}
		const name = (node.value ?? '').trim()
		return BARE_NAME.test(name) && (name.includes('.') || !allowed.has(name))
	}
	return (tree: unknown) => {
		const visit = (node: TreeNode): void => {
			if (!node.children) return
			node.children = node.children.map((child) =>
				isPlaceholder(child) ? literal(child) : child,
			)
			for (const child of node.children) visit(child)
		}
		visit(tree as TreeNode)
	}
}
