import { createConnection } from 'node:net'

/** Send one command to a disposable loopback Redis and read back a number. */
export function redisTestClient(url: URL) {
	if (url.hostname !== '127.0.0.1')
		throw new Error('AIH_COUPON_TRIES_REDIS_URL must be a loopback Redis')
	const send = (...command: (string | number)[]) =>
		new Promise<string[]>((resolve, reject) => {
			const socket = createConnection(Number(url.port), url.hostname)
			socket.on('error', reject)
			socket.once('data', (data) => {
				socket.end()
				const lines = data.toString().split('\r\n')
				if (lines[0]?.startsWith('-')) reject(new Error(lines[0]))
				else resolve(lines)
			})
			socket.write(
				`*${command.length}\r\n${command
					.map((part) => `$${Buffer.byteLength(String(part))}\r\n${part}\r\n`)
					.join('')}`,
			)
		})
	return async (...command: (string | number)[]) =>
		Number((await send(...command))[0]?.slice(1))
}
