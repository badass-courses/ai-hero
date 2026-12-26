// Checks that every installed copy of a patched package really has its patch.
//
// pnpm before 11.21.0 can leave a patched package in its original form when it
// updates an existing `node_modules`, and still exit 0. A newer pnpm doesn't
// repair that, only a new install does. Vercel restores the last build's
// `node_modules`, so a build can ship without the patch. This runs after the
// install, before anything is built.
//
//   node scripts/check-patches.mjs           fails when a patch is missing
//   node scripts/check-patches.mjs --repair  installs again from nothing first,
//                                            only on Vercel
//
// Two kinds of patch can pass without being there: one that only changes a
// file's mode, and one that only removes lines which also appear elsewhere in
// the file. A key without a version, a version range, `{}` and a comment after
// the file name stop the build. We use none of these.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const list = (folder) => {
	try {
		return fs.readdirSync(folder, { withFileTypes: true })
	} catch {
		return []
	}
}

/** `patchedDependencies` in `pnpm-workspace.yaml`, as `name@version` to file. */
export function readPatches(root) {
	const lines = fs
		.readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8')
		.split('\n')
	const start = lines.findIndex((line) => /^patchedDependencies:/.test(line))
	if (start === -1) return []
	const patches = []
	for (const line of lines.slice(start + 1)) {
		if (/^\s*(#.*)?$/.test(line)) continue
		if (!/^\s/.test(line)) break
		const [, , name, version, , file] =
			/^\s+(['"]?)(@?[^@'"]+)@([^'":]+)\1:\s+(['"]?)(.+?)\4\s*$/.exec(line) ??
			[]
		if (!file) throw new Error(`can't read this patch entry: ${line.trim()}`)
		patches.push({ name, version, file: path.join(root, file) })
	}
	if (patches.length === 0) throw new Error('patchedDependencies is empty')
	return patches
}

/** Every folder with its own `node_modules`: the root, the apps and packages. */
export function findWorkspaces(root) {
	const found = []
	const visit = (folder, depth) => {
		if (fs.existsSync(path.join(folder, 'package.json'))) found.push(folder)
		if (depth === 0) return
		for (const entry of list(folder))
			if (
				entry.isDirectory() &&
				entry.name !== 'node_modules' &&
				!entry.name.startsWith('.')
			)
				visit(path.join(folder, entry.name), depth - 1)
	}
	visit(root, 3)
	return found
}

/**
 * Every package the workspaces can load, by following pnpm's links the way Node
 * does. Folders left over from an earlier install aren't linked, so they don't
 * count.
 */
export function findInstalled(root) {
	const installed = new Set()
	const seen = new Set()
	const queue = [
		...findWorkspaces(root).map((folder) => path.join(folder, 'node_modules')),
		path.join(root, 'node_modules/.pnpm/node_modules'),
	]
	while (queue.length > 0) {
		const modules = queue.pop()
		if (seen.has(modules)) continue
		seen.add(modules)
		for (const entry of list(modules)) {
			if (entry.name.startsWith('.')) continue
			const folder = path.join(modules, entry.name)
			if (entry.name.startsWith('@')) {
				queue.push(folder)
				continue
			}
			let real
			try {
				real = fs.realpathSync(folder)
			} catch {
				continue
			}
			if (installed.has(real)) continue
			installed.add(real)
			queue.push(path.join(real, 'node_modules'))
			// pnpm puts a package's dependencies next to it.
			const at = real.lastIndexOf(`${path.sep}node_modules${path.sep}`)
			if (at !== -1) queue.push(path.join(real.slice(0, at), 'node_modules'))
		}
	}
	return installed
}

/** Whether undoing the patch would work, which needs all of it to be there. */
function hasPatch(folder, file) {
	const { status, error } = spawnSync(
		'git',
		['apply', '--reverse', '--check', '-p1', file],
		// Inside a repository git skips files that it ignores, and says nothing.
		{ cwd: folder, env: { ...process.env, GIT_DIR: '/dev/null' } },
	)
	if (error) throw error
	return status === 0
}

/** `undefined` when a half-restored package has no readable `package.json`. */
function versionOf(folder) {
	try {
		return JSON.parse(
			fs.readFileSync(path.join(folder, 'package.json'), 'utf8'),
		).version
	} catch {
		return undefined
	}
}

/** One line for each patch, and whether every copy in use has it. */
export function checkPatches(root) {
	const installed = [...findInstalled(root)]
	return readPatches(root).map(({ name, version, file }) => {
		const copies = installed
			.filter((folder) =>
				folder.endsWith(`${path.sep}node_modules${path.sep}${name}`),
			)
			.map((folder) => ({ folder, found: versionOf(folder) }))
			// It could be this version, so an unreadable copy counts as unpatched.
			.filter(({ found }) => found === undefined || found === version)
		const missing = copies.filter(
			({ folder, found }) => found === undefined || !hasPatch(folder, file),
		)
		return {
			ok: copies.length > 0 && missing.length === 0,
			message:
				copies.length === 0
					? `${name}@${version} is patched but not installed`
					: missing.length > 0
						? `${name}@${version} is installed without its patch (${missing.length} of ${copies.length} copies)`
						: `${name}@${version} has its patch (${copies.length} copies)`,
		}
	})
}

function report(root) {
	const results = checkPatches(root)
	for (const { ok, message } of results)
		console[ok ? 'log' : 'error'](`check-patches: ${message}`)
	return results.every(({ ok }) => ok)
}

function installAgain(root) {
	// Elsewhere these folders can belong to someone's work, or be shared.
	if (!process.env.VERCEL) {
		console.error(
			'check-patches: --repair only runs on Vercel. Here, remove the node_modules folders yourself and install again',
		)
		return false
	}
	console.log('check-patches: installing again without the restored files')
	for (const folder of findWorkspaces(root))
		// Next keeps compiled packages by version, and a patch doesn't change that.
		for (const old of ['node_modules', '.next/cache'])
			fs.rmSync(path.join(folder, old), { recursive: true, force: true })
	const { packageManager } = JSON.parse(
		fs.readFileSync(path.join(root, 'package.json'), 'utf8'),
	)
	const { status } = spawnSync(
		'npx',
		['-y', packageManager, 'install', '--frozen-lockfile'],
		{ cwd: root, stdio: 'inherit' },
	)
	return status === 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	const root = path.dirname(import.meta.dirname)
	const repair = process.argv.includes('--repair')
	if (!report(root) && !(repair && installAgain(root) && report(root))) {
		console.error('check-patches: stopping, so nothing ships without a patch')
		process.exitCode = 1
	}
}
