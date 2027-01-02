import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'

// Also works in source archives and shallow CI checkouts without a Git remote.
const root = import.meta.dirname
const files = ['README.md', ...readdirSync(`${root}/src`, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => `${entry.parentPath.slice(root.length + 1)}/${entry.name}`).sort()]
const digest = createHash('sha256')
for (const path of files) {
  digest.update(path).update('\0').update(readFileSync(`${root}/${path}`)).update('\0')
}
const actual = digest.digest('hex')
if (process.argv.includes('--print')) console.log(actual)
else if (readFileSync(`${root}/upstream.sha256`, 'utf8').trim() !== actual) {
  throw new Error('Draft sources differ from the upstream copy. See UPSTREAM.md before updating.')
}
