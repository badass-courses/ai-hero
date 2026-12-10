import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// Inngest evaluates a function's `idempotency` and its flow-control `key`
// options as CEL when the app syncs. One invalid expression (for example JS
// `??`) makes the whole sync fail with HTTP 400, so no new or changed function
// registers. Every such expression must stay inside a small, known-good CEL
// subset: dotted `event.*` paths, quoted string literals, and `+`.
//
// Scope: the first argument of every `*.createFunction(...)` call under src,
// inline or a same-file `const`, and inside it only `idempotency` plus `key`
// under the flow-control options below.
const SRC = fileURLToPath(new URL('..', import.meta.url))
const FLOW_CONTROL = new Set([
	'concurrency',
	'throttle',
	'debounce',
	'rateLimit',
	'singleton',
	'batchEvents',
])
// Configs passed through from @coursebuilder/core; that package owns them.
const PASS_THROUGH = new Set(['inngest/inngest.config.ts:config'])

const OPERAND = String.raw`(?:event(?:\.[A-Za-z_][A-Za-z0-9_]*)+|"[^"\\]*"|'[^'\\]*')`
const SAFE_CEL = new RegExp(String.raw`^\s*${OPERAND}(?:\s*\+\s*${OPERAND})*\s*$`)

type Found = { where: string; expression: string | null }

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name)
		if (statSync(path).isDirectory())
			return name === 'node_modules' ? [] : sourceFiles(path)
		return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
	})
}

function unwrap(node: ts.Expression): ts.Expression {
	while (
		ts.isAsExpression(node) ||
		ts.isSatisfiesExpression(node) ||
		ts.isParenthesizedExpression(node)
	)
		node = node.expression
	return node
}

function scan(path: string) {
	const rel = path.slice(SRC.length)
	const source = ts.createSourceFile(
		path,
		readFileSync(path, 'utf8'),
		ts.ScriptTarget.Latest,
		true,
	)
	const consts = new Map<string, ts.Expression>()
	const collect = (node: ts.Node) => {
		if (
			ts.isVariableDeclaration(node) &&
			ts.isIdentifier(node.name) &&
			node.initializer
		)
			consts.set(node.name.text, node.initializer)
		ts.forEachChild(node, collect)
	}
	collect(source)

	const found: Found[] = []
	const unresolved: string[] = []
	const at = (node: ts.Node) =>
		`${rel}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
	const literal = (node: ts.Expression): string | null => {
		const value = unwrap(node)
		return ts.isStringLiteral(value) ||
			ts.isNoSubstitutionTemplateLiteral(value)
			? value.text
			: null
	}
	const resolveObject = (node: ts.Expression) => {
		let value = unwrap(node)
		if (ts.isIdentifier(value) && consts.has(value.text))
			value = unwrap(consts.get(value.text)!)
		return ts.isObjectLiteralExpression(value) ? value : null
	}
	const property = (object: ts.ObjectLiteralExpression, name: string) =>
		object.properties.find(
			(p): p is ts.PropertyAssignment =>
				ts.isPropertyAssignment(p) && p.name.getText(source) === name,
		)
	const flowKeys = (node: ts.Expression) => {
		const value = unwrap(node)
		const objects = ts.isArrayLiteralExpression(value)
			? value.elements.map((e) => resolveObject(e as ts.Expression))
			: [resolveObject(value)]
		for (const object of objects) {
			const key = object && property(object, 'key')
			if (key)
				found.push({ where: at(key), expression: literal(key.initializer) })
		}
	}

	const visit = (node: ts.Node) => {
		if (
			ts.isCallExpression(node) &&
			ts.isPropertyAccessExpression(node.expression) &&
			node.expression.name.text === 'createFunction' &&
			node.arguments[0]
		) {
			const arg = node.arguments[0]
			const config = resolveObject(arg)
			if (!config) {
				const name = unwrap(arg).getText(source)
				if (!PASS_THROUGH.has(`${rel}:${name}`))
					unresolved.push(`${at(arg)} ${name}`)
			} else {
				const idempotency = property(config, 'idempotency')
				if (idempotency)
					found.push({
						where: at(idempotency),
						expression: literal(idempotency.initializer),
					})
				for (const name of FLOW_CONTROL) {
					const option = property(config, name)
					if (option) flowKeys(option.initializer)
				}
			}
		}
		ts.forEachChild(node, visit)
	}
	visit(source)
	return { found, unresolved }
}

describe('Inngest CEL key expressions', () => {
	const results = sourceFiles(SRC).map(scan)
	const expressions = results.flatMap((r) => r.found)
	const unresolved = results.flatMap((r) => r.unresolved)

	it('resolves every createFunction config', () => {
		expect(unresolved).toEqual([])
	})

	it('finds the registered key expressions', () => {
		expect(expressions.length).toBeGreaterThan(20)
		expect(expressions.map(({ expression }) => expression)).toContain(
			'event.data.couponId + ":" + event.data.expiresAt',
		)
	})

	it.each(expressions)('$where is a plain CEL string literal', ({ expression }) => {
		expect(expression).not.toBeNull()
		expect(expression).toMatch(SAFE_CEL)
	})

	it('rejects JS-only operators, with or without event paths', () => {
		for (const bad of [
			'event.data.a + ":" + (event.data.b ?? "none")',
			'"a" ?? "b"',
			'event.data.a || event.data.b',
			'`${event.data.a}`',
		]) {
			expect(bad).not.toMatch(SAFE_CEL)
		}
	})
})
