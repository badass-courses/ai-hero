// @ts-nocheck: untyped Node operator tooling, covered by rig.test.mjs; not app code.
// The rig's database without Docker. Runs inside a disposable MySQL that exports
// MYSQL_HOST, MYSQL_PORT, MYSQL_USER and MYSQL_PASSWORD:
//   fleet-mysql run --version 8.0 -- node scripts/commerce-rig/local-db.mjs
// It makes the rig's user and database, records which clone they belong to, then
// serves them on the rig's own port.
import net from 'node:net'
import mysql from 'mysql2/promise'
import { claimDatabase } from './local-owner.mjs'
import { ports } from './safety.mjs'

const { MYSQL_HOST: host, MYSQL_PORT, MYSQL_USER: user, MYSQL_PASSWORD: password } = process.env
if (!['127.0.0.1', 'localhost'].includes(host) || !MYSQL_PORT) throw new Error('local-db runs only inside a disposable loopback MySQL')
const port = Number(MYSQL_PORT)
const server = net.createServer(client => {
  const upstream = net.connect(port, host)
  client.on('error', () => upstream.destroy())
  upstream.on('error', () => client.destroy())
  client.pipe(upstream).pipe(client)
})
// Take the port first: if another rig is serving on it, nothing is created here.
await new Promise((resolve, reject) => {
  server.once('error', error => reject(new Error(`Port ${ports.db} is not free (${error.code}); pick another RIG_SLOT`)))
  server.listen(ports.db, '127.0.0.1', resolve)
})
try {
  const db = await mysql.createConnection({ host, port, user, password })
  try { await claimDatabase(async sql => (await db.query(sql))[0]) } finally { await db.end() }
  console.log(`ok rig database on 127.0.0.1:${ports.db}; leave this running`)
} catch (error) {
  server.close()
  throw error
}
