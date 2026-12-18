import { teamTelemetryResponse } from '@/lib/team-telemetry/http'

export const dynamic = 'force-dynamic'

export async function GET(
	request: Request,
	{ params }: { params: Promise<{ teamId: string }> },
) {
	const { teamId } = await params
	return teamTelemetryResponse(request, teamId)
}
