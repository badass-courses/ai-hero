import { teamTelemetryResponse } from '@/lib/team-telemetry/http'

export const dynamic = 'force-dynamic'

export function GET(request: Request) {
	return teamTelemetryResponse(request)
}
