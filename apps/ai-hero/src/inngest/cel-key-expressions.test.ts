import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// Inngest evaluates function `idempotency` and flow-control `key` options as
// CEL when the app syncs. One invalid expression (for example JS `??`) makes
// the whole sync fail with HTTP 400, so no new or changed function registers.
// Keep every key inside a small, known-good CEL subset: dotted `event.*`
// paths, quoted string literals, and `+`.
const ROOT = fileURLToPath(new URL('.', import.meta.url))
const KEY_PROPS = new Set(['idempotency', 'key'])
const OPERAND = String.raw`(?:event(?:\.[A-Za-z_][A-Za-z0-9_]*)+|"[^"\\]*"|'[^'\\]*')`
const SAFE_CEL = new RegExp(String.raw`^\s*${OPERAND}(?:\s*\+\s*${OPERAND})*\s*$`)

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name)
		if (statSync(path).isDirectory()) return sourceFiles(path)
		return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
	})
}

function keyExpressions(path: string) {
	const source = ts.createSourceFile(
		path,
		readFileSync(path, 'utf8'),
		ts.ScriptTarget.Latest,
		true,
	)
	const found: Array<{ where: string; expression: string }> = []
	const visit = (node: ts.Node) => {
		if (
			ts.isPropertyAssignment(node) &&
			KEY_PROPS.has(node.name.getText(source)) &&
			(ts.isStringLiteral(node.initializer) ||
				ts.isNoSubstitutionTemplateLiteral(node.initializer))
		) {
			const { line } = source.getLineAndCharacterOfPosition(node.getStart())
			found.push({
				where: `${path.slice(ROOT.length)}:${line + 1}`,
				expression: node.initializer.text,
			})
		}
		ts.forEachChild(node, visit)
	}
	visit(source)
	return found
}

describe('Inngest CEL key expressions', () => {
	const expressions = sourceFiles(ROOT).flatMap(keyExpressions)
	const celExpressions = expressions.filter(({ expression }) =>
		/\bevent\./.test(expression),
	)

	it('finds the registered key expressions', () => {
		expect(celExpressions.length).toBeGreaterThan(20)
		expect(celExpressions.map(({ expression }) => expression)).toContain(
			'event.data.couponId + ":" + event.data.expiresAt',
		)
	})

	it.each(celExpressions)('$where is plain CEL', ({ expression }) => {
		expect(expression).toMatch(SAFE_CEL)
	})

	it('rejects JS-only operators', () => {
		for (const bad of [
			'event.data.a + ":" + (event.data.b ?? "none")',
			'event.data.a || event.data.b',
			'`${event.data.a}`',
		]) {
			expect(bad).not.toMatch(SAFE_CEL)
		}
	})
})
