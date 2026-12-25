import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { revalidatePath } from 'next/cache'
import * as eventActions from '@/app/(content)/events/[slug]/edit/actions'
import { RESOURCE_UPDATED_EVENT } from '@/inngest/events/resource-management'
import { inngest } from '@/inngest/inngest.server'
import ts from 'typescript'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { existingReadActions, guardedEventActions } from './server-action-export-allowlist'

const readName = /^(get|list|find|load)/

function bindingNames(name: ts.BindingName): string[] {
	return ts.isIdentifier(name)
		? [name.text]
		: name.elements.flatMap((element) =>
				ts.isBindingElement(element) ? bindingNames(element.name) : [],
			)
}

function readActionExports(
	path: string,
	source: string,
	include = (name: string) => readName.test(name),
): string[] {
	const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest)
	const [first] = file.statements
	if (
		!first ||
		!ts.isExpressionStatement(first) ||
		!ts.isStringLiteral(first.expression) ||
		first.expression.text !== 'use server'
	) {
		return []
	}

	return file.statements.flatMap((statement) => {
		if (ts.isExportDeclaration(statement)) {
			if (statement.isTypeOnly) return []
			const clause = statement.exportClause
			// Require explicit names rather than silently skipping a wildcard.
			if (!clause) return ['*']
			const names = ts.isNamespaceExport(clause)
				? [clause.name.text]
				: clause.elements
						.filter((item) => !item.isTypeOnly)
						.map((item) => item.name.text)
			return names.filter(include)
		}

		if (!ts.canHaveModifiers(statement)) return []
		const modifiers = ts.getModifiers(statement)
		if (
			!modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) ||
			modifiers.some(
				({ kind }) =>
					kind === ts.SyntaxKind.DefaultKeyword || kind === ts.SyntaxKind.DeclareKeyword,
			)
		) {
			return []
		}

		if (ts.isVariableStatement(statement)) {
			return statement.declarationList.declarations
				.flatMap((declaration) => bindingNames(declaration.name))
				.filter(include)
		}

		if (
			ts.isFunctionDeclaration(statement) ||
			ts.isClassDeclaration(statement) ||
			ts.isEnumDeclaration(statement) ||
			ts.isModuleDeclaration(statement)
		) {
			const name = statement.name?.text
			if (name && include(name)) return [name]
		}
		return []
	})
}

it('detects read-shaped value exports only at a module-level server action boundary', () => {
	expect(
		readActionExports('fixture.ts', `
			// A comment before the directive is fine.
			"use server";
			export async function getRecord() {}
			export const update = async () => {}, loadRecord = async () => {};
			export { lookup as findRecord, getInternal as saveRecord } from './queries';
			export { type getType } from './types';
			export type listType = string;
			export default async function getDefault() {}
		`),
	).toEqual(['getRecord', 'loadRecord', 'findRecord'])
	expect(readActionExports('fixture.ts', `'use server'; export * from './queries'`)).toEqual(['*'])
	expect(
		readActionExports('fixture.ts', `import 'server-only'; export async function getRecord() { 'use server' }`),
	).toEqual([])
})

it('adds no read-shaped exports to use-server modules', () => {
	const root = fileURLToPath(new URL('../', import.meta.url))
	const paths = globSync('**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}', { cwd: root })
	const found = new Set(
		paths.flatMap((path) =>
			readActionExports(path, readFileSync(join(root, path), 'utf8')).map(
				(name) => `${path}#${name}`,
			),
		),
	)
	const allowed = new Set(Object.keys(existingReadActions))

	expect(
		[...found].filter((entry) => !allowed.has(entry)).sort(),
		'Move reads into a server-only module. Name exports explicitly; do not add new reads to the allowlist.',
	).toEqual([])
	expect(
		[...allowed].filter((entry) => !found.has(entry)).sort(),
		'Remove stale entries from the server action allowlist.',
	).toEqual([])
})

it('keeps only authorized editor operations on the action boundary', () => {
	const root = fileURLToPath(new URL('../lib/', import.meta.url))
	const actions = (file: string) => {
		const source = readFileSync(join(root, file), 'utf8')
		return readActionExports(file, source, () => true).sort()
	}

	expect(actions('lessons-query.ts')).toEqual(['autoUpdateLesson', 'updateLesson'])
	expect(actions('solutions-query.ts')).toEqual([
		'createSolution',
		'deleteSolution',
		'updateSolution',
	])
	expect(actions('resources/create-resources.ts')).toEqual(['createResource'])
	expect(actions('products-query.ts')).not.toContain('addResourceToProduct')
	for (const file of [
		'claim-product.server.ts',
		'product-data.server.ts',
		'product-write.server.ts',
		'lesson-write.server.ts',
		'resources/resource-creation-effects.server.ts',
		'solution-data.server.ts',
		'transcript-query.ts',
	]) {
		expect(readFileSync(join(root, file), 'utf8')).toMatch(/^import 'server-only'/)
		expect(actions(file)).toEqual([])
	}
})

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
const { findFirst, getServerAuthSession } = vi.hoisted(() => ({
	findFirst: vi.fn(),
	getServerAuthSession: vi.fn(),
}))
vi.mock('@/db', () => ({ db: { query: { contentResource: { findFirst } } } }))
vi.mock('@/inngest/inngest.server', () => ({ inngest: { send: vi.fn() } }))
vi.mock('@/server/auth', () => ({ getServerAuthSession }))

const can = vi.fn()
const event = {
	id: 'event-test',
	type: 'event',
	deletedAt: null,
	fields: { slug: 'editor-workshop' },
}

beforeEach(() => {
	vi.resetAllMocks()
})

function setSession(user: { id: string } | null, mayUpdate: boolean) {
	can.mockReturnValue(mayUpdate)
	getServerAuthSession.mockResolvedValue({
		session: user && { user },
		ability: { can },
	})
}

it('requires each event editor action to be allowlisted and tested', () => {
	expect(Object.keys(eventActions).sort()).toEqual([...guardedEventActions].sort())
})

it('does not invalidate a stored slug that spans multiple path segments', async () => {
	setSession({ id: 'editor-test' }, true)
	findFirst.mockResolvedValue({ ...event, fields: { slug: 'workshop/part-two' } })

	await expect(eventActions.onEventSave(event.id)).rejects.toThrow('Invalid event slug')
	expect(inngest.send).not.toHaveBeenCalled()
	expect(revalidatePath).not.toHaveBeenCalled()
})

describe.each(guardedEventActions)('%s', (actionName) => {
	const action = eventActions[actionName]

	it.each([
		{ user: null, mayUpdate: true },
		{ user: { id: 'viewer-test' }, mayUpdate: false },
	])('refuses calls without an editor session ($user)', async ({ user, mayUpdate }) => {
		setSession(user, mayUpdate)

		await expect(action(event.id)).rejects.toThrow('Unauthorized')

		expect(findFirst).not.toHaveBeenCalled()
		expect(inngest.send).not.toHaveBeenCalled()
		expect(revalidatePath).not.toHaveBeenCalled()
	})

	it('does not enqueue for a non-event resource', async () => {
		setSession({ id: 'editor-test' }, true)
		findFirst.mockResolvedValue({
			...event,
			type: 'post',
		})

		await expect(action(event.id)).rejects.toThrow('Event not found')
		expect(inngest.send).not.toHaveBeenCalled()
		expect(revalidatePath).not.toHaveBeenCalled()
	})

	it('enqueues calendar sync for an editor', async () => {
		setSession({ id: 'editor-test' }, true)
		findFirst.mockResolvedValue(event)

		const result = await action(event.id)

		expect(can).toHaveBeenCalledWith('update', 'Content')
		expect(findFirst).toHaveBeenCalledTimes(1)
		expect(inngest.send).toHaveBeenCalledTimes(1)
		expect(inngest.send).toHaveBeenCalledWith({
			name: RESOURCE_UPDATED_EVENT,
			data: { id: event.id, type: 'event' },
		})

		if (actionName === 'onEventSave') {
			expect(revalidatePath).toHaveBeenCalledTimes(1)
			expect(revalidatePath).toHaveBeenCalledWith('/events/editor-workshop')
		} else {
			expect(result).toEqual({ success: true, eventId: event.id })
			expect(revalidatePath).not.toHaveBeenCalled()
		}
	})
})
