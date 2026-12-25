// @ts-nocheck: untyped Node operator tooling, covered by rig.test.mjs; not app code.
// Loaded only by rig-owned Node children. No application source changes.
// Fail closed: fixtures must not call email/support/media/analytics providers.
const net = require('node:net')
const tls = require('node:tls')
const { syncBuiltinESMExports } = require('node:module')
const slot = Number(process.env.RIG_SLOT || 0)
if (!Number.isInteger(slot) || slot < 0 || slot > 9) throw new Error('commerce-rig: invalid slot')
const localPorts = new Set([9, 3310 + slot * 10, 3311 + slot * 10, 18288 + slot * 10, 18289 + slot * 10, 13316 + slot * 10])
// Turbopack runs loaders as `node <.next chunk> <port>` and connects back to its
// parent on that loopback port. Allow only that port, only for the rig's own build.
const ipcPort = turbopackIpcPort(process.argv, process.env.COMMERCE_RIG_NEXT_DIR)
if (ipcPort) localPorts.add(ipcPort)
function turbopackIpcPort(argv, nextDir) {
  if (!nextDir || !require('node:path').isAbsolute(nextDir) || !argv[1] || !/^\d{1,5}$/.test(argv[2] || '')) return null
  const script = require('node:path').resolve(argv[1])
  return script.startsWith(nextDir + '/') ? Number(argv[2]) : null
}
const compOnlyPort = Number(process.env.RIG_COMP_ONLY_DB_PORT || 0)
if (compOnlyPort) {
  if (![3307, 13316].includes(compOnlyPort)) throw new Error('commerce-rig: invalid comp fixture DB port')
  localPorts.add(compOnlyPort)
}
function allowed(host, port) {
  host = String(host || 'localhost').toLowerCase()
  return ((host === '127.0.0.1' || host === 'localhost' || host === '::1') && localPorts.has(Number(port))) || (!compOnlyPort && host === 'api.stripe.com' && Number(port) === 443)
}
function check(args) {
  let first = args[0]
  if (Array.isArray(first)) return check(first)
  const options = typeof first === 'object' && first !== null ? first : { port: first, host: typeof args[1] === 'string' ? args[1] : 'localhost' }
  // IPC between Next.js processes is permitted; outbound Unix sockets are not.
  if (options.path || typeof first === 'string' && !/^\d+$/.test(first)) throw new Error('commerce-rig: outbound Unix socket blocked')
  if (!allowed(options.hostname ?? options.host, options.port)) throw new Error('commerce-rig: third-party network call blocked')
}
const socketConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) { check(args); return socketConnect.apply(this, args) }
const tlsConnect = tls.connect
tls.connect = function (...args) { check(args); return tlsConnect.apply(this, args) }
const originalFetch = globalThis.fetch
if (originalFetch) globalThis.fetch = function (input, options) {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
  if (!allowed(url.hostname, url.port || (url.protocol === 'https:' ? 443 : 80))) return Promise.reject(new Error('commerce-rig: third-party fetch blocked'))
  return originalFetch.call(this, input, options)
}
require('./search-stub.cjs').install()
syncBuiltinESMExports()
if (process.env.COMMERCE_RIG_RUN) require('./stripe-metadata.cjs').install(process.env.COMMERCE_RIG_RUN)
module.exports = { allowed, check, turbopackIpcPort }
