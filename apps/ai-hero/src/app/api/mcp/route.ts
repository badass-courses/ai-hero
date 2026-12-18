import type { NextRequest } from 'next/server'
import { patGrants } from './auth'
import { handleMcp } from './protocol'

export const maxDuration = 60
export function POST(request: NextRequest) {
	return handleMcp(request, () => patGrants(request))
}
export const GET = POST
export const DELETE = POST
