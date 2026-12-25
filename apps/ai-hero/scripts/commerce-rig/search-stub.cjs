// @ts-nocheck: untyped Node operator tooling, covered by rig.test.mjs; not app code.
// The search box waits for a result while the page renders on the server, and
// never stops if the search fails. Answer the app's searches with nothing found.
const http = require('node:http')
const https = require('node:https')
const { duplexPair } = require('node:stream')
// The app's host when none is set, and the port safety.mjs gives it.
const isSearch = options => options?.hostname === 'test' && Number(options.port) === 9
const server = http.createServer(async (request, response) => {
  let body = ''
  for await (const chunk of request) body += chunk
  const { searches = [] } = JSON.parse(body || '{}')
  const nothing = ({ q = '*', per_page = 10, collection = '' }) => ({ found: 0, hits: [], out_of: 0, page: 1, facet_counts: [], search_time_ms: 0, request_params: { q, per_page, collection_name: collection } })
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify({ results: searches.map(nothing) }))
})
function install() {
  const request = https.request
  https.request = function (options, ...rest) {
    if (!isSearch(options)) return request.call(this, options, ...rest)
    const [near, far] = duplexPair()
    // A request sets these on its socket; a stream in memory has none.
    for (const name of ['setTimeout', 'setNoDelay', 'setKeepAlive', 'ref', 'unref']) near[name] = () => near
    server.emit('connection', far)
    return http.request({ ...options, protocol: 'http:', agent: undefined, createConnection: () => near }, ...rest)
  }
}
module.exports = { install }
