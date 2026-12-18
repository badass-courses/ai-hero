#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'

import { runTeamStatsCli } from './cli.js'

process.exitCode = await runTeamStatsCli(process.argv.slice(2), {
	env: process.env,
	readFile: (path) => readFile(path, 'utf8'),
	writeFile: (path, data) => writeFile(path, data, { mode: 0o600, flag: 'wx' }),
	fetch,
	stdout: (data) => process.stdout.write(data),
	stderr: (data) => process.stderr.write(data),
})
