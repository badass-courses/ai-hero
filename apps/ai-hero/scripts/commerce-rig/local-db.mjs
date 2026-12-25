// @ts-nocheck: untyped Node operator tooling, covered by rig.test.mjs; not app code.
// The rig's database without Docker. Runs inside a disposable MySQL that exports
// MYSQL_HOST, MYSQL_PORT, MYSQL_USER and MYSQL_PASSWORD:
//   fleet-mysql run --version 8.0 -- node scripts/commerce-rig/local-db.mjs
// It makes the rig's user and database, then serves them on the rig's own port.
import net from 'node:net'
import mysql from 'mysql2/promise'
import { ports } from './safety.mjs'

const { MYSQL_HOST: host, MYSQL_PORT, MYSQL_USER: user, MYSQL_PASSWORD: password } = process.env
if (!['127.0.0.1', 'localhost'].includes(host) || !MYSQL_PORT) throw new Error('local-db runs only inside a disposable loopback MySQL')
const port = Number(MYSQL_PORT)
const db = await mysql.createConnection({ host, port, user, password })
await db.query('CREATE DATABASE commerce_rig')
await db.query("CREATE USER 'rig'@'%' IDENTIFIED BY 'rig-local-only'")
await db.query("GRANT ALL ON commerce_rig.* TO 'rig'@'%'")
await db.end()
net.createServer(client => {
  const server = net.connect(port, host)
  client.on('error', () => server.destroy())
  server.on('error', () => client.destroy())
  client.pipe(server).pipe(client)
}).listen(ports.db, '127.0.0.1', () => console.log(`ok rig database on 127.0.0.1:${ports.db}; leave this running`))
