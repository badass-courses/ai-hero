/**
 * Renders a bare-name MDX expression — `{course}`, `{input.courseTitle}` — as
 * the literal text it was typed as.
 *
 * A bare name outside the caller's compile scope is an author's placeholder
 * in prose ("Refund requested - {course}"). Left as an expression, it throws
 * `ReferenceError` at render time, past `compileMDX`'s escaped-markdown fallback.
 * Scoped names and expressions like `{' '}` are left for the static MDX guard.
 */

type TreeNode = {
	type: string
	value?: string
	children?: TreeNode[]
}

const BARE_NAME = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/

function isBareNameExpression(node: TreeNode): boolean {
	return (
		(node.type === 'mdxTextExpression' || node.type === 'mdxFlowExpression') &&
		BARE_NAME.test((node.value ?? '').trim())
	)
}

function literal(node: TreeNode): TreeNode {
	const text: TreeNode = { type: 'text', value: `{${node.value}}` }
	return node.type === 'mdxFlowExpression'
		? { type: 'paragraph', children: [text] }
		: text
}

export function remarkLiteralPlaceholders({
	allowedIdentifiers = [],
}: {
	allowedIdentifiers?: readonly string[]
} = {}) {
	const allowed = new Set(allowedIdentifiers)
	return (tree: unknown) => {
		const visit = (node: TreeNode): void => {
			if (!node.children) return
			node.children = node.children.map((child) =>
				isBareNameExpression(child) && !allowed.has((child.value ?? '').trim())
					? literal(child)
					: child,
			)
			for (const child of node.children) visit(child)
		}
		visit(tree as TreeNode)
	}
}
