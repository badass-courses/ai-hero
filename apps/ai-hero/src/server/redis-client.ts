import { Redis } from '@upstash/redis'

export const redis = Redis.fromEnv({ signal: () => AbortSignal.timeout(750) })
