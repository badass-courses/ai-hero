import { isPreviewDeployment } from '@/lib/preview-deployment.mjs'
import {
	methodResponse,
	privateHeaders as headers,
} from '@/lib/team-telemetry/methods'
import {
	bearerOnlyAuth,
	teamTelemetryAudit,
	teamTelemetryReads,
} from '@/lib/team-telemetry/ports'
import { handleTeamTelemetryMcp } from '@ai-hero/team-telemetry'
import { Layer } from 'effect'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(request: Request) {
	if (isPreviewDeployment()) return new Response(null, { status: 404, headers })
	return handleTeamTelemetryMcp(request, {
		ports: Layer.mergeAll(
			bearerOnlyAuth(request),
			teamTelemetryReads,
			teamTelemetryAudit,
		),
	})
}

export const GET = methodResponse(405, 'POST')
export const DELETE = GET
export const PUT = GET
export const PATCH = GET
export const OPTIONS = methodResponse(204, 'DELETE, GET, HEAD, OPTIONS, POST')
