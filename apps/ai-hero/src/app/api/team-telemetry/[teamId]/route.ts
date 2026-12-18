import { readOnly, readOptions } from '@/lib/team-telemetry/methods'
import { teamTelemetryResponse } from '@/lib/team-telemetry/http'

export const dynamic = 'force-dynamic'

export async function GET(
	request: Request,
	{ params }: { params: Promise<{ teamId: string }> },
) {
	const { teamId } = await params
	return teamTelemetryResponse(request, teamId)
}

export const OPTIONS = readOptions
export const POST = readOnly
export const DELETE = readOnly
export const PATCH = readOnly
export const PUT = readOnly
