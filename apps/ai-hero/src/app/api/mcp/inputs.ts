import { z } from 'zod'

export const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:~-]{0,190}$/)
export const limit = z.int().min(1).max(100).default(20)
export const range = z.enum(['24h', '7d', '30d', '90d', 'all']).default('30d')
export const productWindow = z.strictObject({ range, productId: id.optional() })
