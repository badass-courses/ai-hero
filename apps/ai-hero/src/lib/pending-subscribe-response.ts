export function pendingSubscribeResponse() {
	return Response.json({ ok: true, state: 'awaiting-confirmation' })
}
