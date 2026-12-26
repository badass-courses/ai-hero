import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { onTestFinished, test } from 'vitest'

const script = fileURLToPath(new URL('../../../../scripts/check-patches.mjs', import.meta.url))

const PATCH = `diff --git a/index.js b/index.js
--- a/index.js
+++ b/index.js
@@ -1,3 +1,4 @@
 first
-second
+second, fixed
+third, added
 last
diff --git a/lib/other.js b/lib/other.js
--- a/lib/other.js
+++ b/lib/other.js
@@ -1,2 +1,2 @@
 one
-two
+two, fixed
`
const before = {
	'index.js': 'first\nsecond\nlast\n',
	'lib/other.js': 'one\ntwo\n',
}
const after = {
	'index.js': 'first\nsecond, fixed\nthird, added\nlast\n',
	'lib/other.js': 'one\ntwo, fixed\n',
}

const HOISTED = 'node_modules/.pnpm/node_modules/@scope/patched'
const CONFIG = 'packages/config/lint/node_modules/@scope/patched'

/** A small workspace, installed the way pnpm lays it out. */
type Files = Record<string, string>
type Copy = { files?: Files; version?: string; linked?: boolean; at?: string; broken?: boolean }
type Options = { copies?: Copy[]; patches?: string; repaired?: Files; git?: boolean; installExit?: number; vercel?: boolean; noGit?: boolean }
function workspace({ copies = [{}], patches, repaired, git = false, installExit = 0, vercel = true, noGit = false }: Options = {}) {
	const root = fs.mkdtempSync(path.join(tmpdir(), 'check-patches-'))
	onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))
	const write = (file: string, content: string) => {
		fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
		fs.writeFileSync(path.join(root, file), content)
	}
	const link = (from: string, to: string) => {
		fs.mkdirSync(path.dirname(path.join(root, from)), { recursive: true })
		fs.symlinkSync(path.join(root, to), path.join(root, from))
	}
	const install = (folder: string, files: Files, version = '1.0.0') => {
		const at = `node_modules/.pnpm/${folder}/node_modules/@scope/patched`
		write(`${at}/package.json`, JSON.stringify({ version }))
		for (const [file, content] of Object.entries(files))
			write(`${at}/${file}`, content)
		return at
	}
	write('package.json', '{"packageManager":"pnpm@1.2.3"}')
	write('apps/site/package.json', '{}')
	write('packages/config/lint/package.json', '{}')
	write('apps/site/.next/cache/old', '')
	write('apps/site/.next/keep', '')
	write('patches/one.patch', PATCH)
	write(
		'pnpm-workspace.yaml',
		patches ??
			`packages:\n  - 'apps/*'\npatchedDependencies:\n  # Why it is here.\n  '@scope/patched@1.0.0': patches/one.patch\n\noverrides:\n  other: 1.0.0\n`,
	)
	write('scripts/check-patches.mjs', '')
	fs.copyFileSync(script, path.join(root, 'scripts/check-patches.mjs'))
	copies.forEach(({ files = after, version, linked = true, at: from, broken }, index) => {
		const at = install(`patched@${index}`, files, version)
		if (broken) fs.rmSync(path.join(root, at, 'package.json'))
		if (from) return link(from, at)
		if (!linked) return
		// The site needs `parent`, and only `parent` needs the patched package.
		const parent = `node_modules/.pnpm/parent@${index}/node_modules`
		write(`${parent}/parent/package.json`, '{"version":"1.0.0"}')
		link(`${parent}/@scope/patched`, at)
		link(`apps/site/node_modules/parent-${index}`, `${parent}/parent`)
	})
	if (git) {
		write('.gitignore', 'node_modules\n')
		spawnSync('git', ['init', '-q'], { cwd: root })
	}
	// Stands in for `npx pnpm install`. It writes down what was left and its
	// arguments, then installs the files a test gives it.
	write(
		'bin/npx',
		`#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const root = ${JSON.stringify(root)}
fs.writeFileSync(root + '/npx.json', JSON.stringify({
	args: process.argv.slice(2),
	left: ['node_modules', 'apps/site/node_modules', 'apps/site/.next/cache', 'apps/site/.next/keep'].filter((file) => fs.existsSync(path.join(root, file))),
}))
const files = ${JSON.stringify(repaired ?? null)}
if (!files) process.exit(1)
const at = root + '/apps/site/node_modules/@scope/patched'
fs.mkdirSync(at + '/lib', { recursive: true })
fs.writeFileSync(at + '/package.json', '{"version":"1.0.0"}')
for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(at, file), content)
process.exit(${installExit})
`,
	)
	fs.chmodSync(path.join(root, 'bin/npx'), 0o755)

	return (...args: string[]) => {
		const { status, stdout, stderr } = spawnSync(
			process.execPath,
			['../../scripts/check-patches.mjs', ...args],
			{
				// Vercel runs the install from the site's folder.
				cwd: path.join(root, 'apps/site'),
				encoding: 'utf8',
				env: {
					...process.env,
					VERCEL: vercel ? '1' : undefined,
					PATH: noGit
						? `${root}/bin`
						: `${root}/bin${path.delimiter}${process.env.PATH}`,
				},
			},
		)
		const log = path.join(root, 'npx.json')
		return {
			status,
			output: stdout + stderr,
			left: (file: string) => fs.existsSync(path.join(root, file)),
			reinstall: fs.existsSync(log)
				? JSON.parse(fs.readFileSync(log, 'utf8'))
				: undefined,
		}
	}
}

test('passes when every copy has its patch', () => {
	const { status, output } = workspace({ copies: [{}, {}] })()
	assert.equal(status, 0, output)
	assert.match(output, /@scope\/patched@1\.0\.0 has its patch \(2 copies\)/)
})

for (const [what, copies] of <Array<[string, Copy[]]>>[
	['one of two copies has the original files', [{}, { files: before }]],
	[
		'only part of the patch is there',
		[{ files: { ...after, 'lib/other.js': before['lib/other.js'] } }],
	],
	['only another version is installed', [{ version: '1.0.1' }]],
	['nothing links to it', [{ linked: false }]],
	['a hoisted copy has the original files', [{}, { files: before, at: HOISTED }]],
	['a config package uses the original files', [{}, { files: before, at: CONFIG }]],
	['a copy was only partly restored', [{}, { broken: true }]],
])
	test(`fails and names the package when ${what}`, () => {
		const { status, output, reinstall } = workspace({ copies })()
		assert.equal(status, 1, output)
		assert.match(
			output,
			/@scope\/patched@1\.0\.0 is (installed without|patched)/,
		)
		assert.equal(reinstall, undefined)
	})

test('sees a missing patch inside a repository that ignores the files', () => {
	const run = workspace({ copies: [{ files: before }], git: true })
	assert.equal(run().status, 1)
})

test('leaves out folders that nothing uses', () => {
	const copies = [
		{},
		{ files: before, linked: false },
		// Another version has no patch, and doesn't need one.
		{ files: before, version: '2.0.0' },
	]
	const { status, output } = workspace({ copies })()
	assert.equal(status, 0, output)
	assert.match(output, /\(1 copies\)/)
})

test('stops when git is missing', () => {
	assert.equal(workspace({ noGit: true })().status, 1)
})

test('stops when it cannot read the list of patches', () => {
	for (const patches of [
		'patchedDependencies:\n  broken\n',
		"patchedDependencies:\n  '@scope/patched@1.0.0': patches/one.patch\n  broken\n",
		'patchedDependencies:\n\noverrides:\n  other: 1.0.0\n',
	])
		assert.equal(workspace({ patches })().status, 1)
})

test('has nothing to check without patches', () => {
	const run = workspace({ patches: "packages:\n  - 'apps/*'\n" })
	assert.equal(run().status, 0)
})

test('--repair installs again from nothing, then checks again', () => {
	const copies = [{ files: before }]
	const { status, output, reinstall } = workspace({
		copies,
		repaired: after,
	})('--repair')
	assert.equal(status, 0, output)
	assert.deepEqual(reinstall, {
		args: ['-y', 'pnpm@1.2.3', 'install', '--frozen-lockfile'],
		// Next's compile cache goes too, but not the rest of its folder.
		left: ['apps/site/.next/keep'],
	})
	assert.match(output, /installing again/)
	assert.match(output, /has its patch/)
})

test('--repair fails when a new install does not help', () => {
	for (const repaired of [before, undefined]) {
		const copies = [{ files: before }]
		const { status, output } = workspace({ copies, repaired })('--repair')
		assert.equal(status, 1, output)
		assert.match(output, /stopping/)
	}
})

test('--repair fails when the new install does', () => {
	const { status, reinstall } = workspace({
		copies: [{ files: before }],
		repaired: after,
		installExit: 1,
	})('--repair')
	assert.equal(status, 1)
	assert.ok(reinstall)
})

test('--repair replaces a copy that was only partly restored', () => {
	const { status, output } = workspace({
		copies: [{ broken: true }],
		repaired: after,
	})('--repair')
	assert.equal(status, 0, output)
})

test('--repair removes nothing outside Vercel', () => {
	const { status, output, reinstall, left } = workspace({
		copies: [{ files: before }],
		repaired: after,
		vercel: false,
	})('--repair')
	assert.equal(status, 1)
	assert.match(output, /only runs on Vercel/)
	assert.equal(reinstall, undefined)
	assert.ok(left('apps/site/node_modules/parent-0'))
	assert.ok(left('apps/site/.next/cache/old'))
})

test('--repair leaves a good install alone', () => {
	const { status, reinstall } = workspace()('--repair')
	assert.equal(status, 0)
	assert.equal(reinstall, undefined)
})
