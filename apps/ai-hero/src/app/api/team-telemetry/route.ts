import { readOnly, readOptions } from '@/lib/team-telemetry/methods'
import { teamTelemetryResponse } from '@/lib/team-telemetry/http'

export const dynamic = 'force-dynamic'

export function GET(request: Request) {
	return teamTelemetryResponse(request)
}

export const OPTIONS = readOptions
export const POST = readOnly
export const DELETE = readOnly
export const PATCH = readOnly
export const PUT = readOnly
