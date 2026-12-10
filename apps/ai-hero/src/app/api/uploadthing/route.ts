import { withoutPreviewWrites } from '@/lib/preview-effects'
import { withSkill } from '@/server/with-skill'
import { ourFileRouter } from '@/uploadthing/core'
import { createRouteHandler } from 'uploadthing/next'

const handlers = createRouteHandler({
	router: ourFileRouter,
})

export const GET = withoutPreviewWrites('Uploadthing uploads', withSkill(handlers.GET))
export const POST = withoutPreviewWrites('Uploadthing uploads', withSkill(handlers.POST))
