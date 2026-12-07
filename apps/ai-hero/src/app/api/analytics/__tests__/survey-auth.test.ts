import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({ select: vi.fn(), findFirst: vi.fn() }))
const deniedAbility = { can: () => false }

vi.mock('@/db', () => ({
	db: {
		select: mocks.select,
		query: { contentResource: { findFirst: mocks.findFirst } },
	},
}))
vi.mock('@/db/schema', () => ({}))
vi.mock('@/server/auth', () => ({
	getServerAuthSession: async () => ({ session: null, ability: deniedAbility }),
}))
vi.mock('@/server/ability-for-request', () => ({
	getUserAbilityForRequest: async () => ({
		user: null,
		ability: deniedAbility,
	}),
}))
vi.mock('@/server/with-skill', () => ({
	withSkill: (handler: unknown) => handler,
}))

import { GET as listSurveys } from '../surveys/route'
import { GET as readSurvey } from '../surveys/[id]/route'

it.each([
	['/api/analytics/surveys', listSurveys],
	[
		'/api/analytics/surveys/fixture',
		(request: NextRequest) =>
			readSurvey(request, { params: Promise.resolve({ id: 'fixture' }) }),
	],
] as const)(
	'offers analytics recovery before any data query on %s',
	async (path, handle) => {
		const response = await handle(
			new NextRequest(`https://example.test${path}`),
		)
		expect(response.status).toBe(401)
		expect(await response.json()).toMatchObject({
			ok: false,
			error: { code: 'AUTH_REQUIRED', message: 'Unauthorized' },
			fix: expect.stringContaining(
				'/admin/analytics, and choose Copy agent prompt',
			),
		})
		expect(mocks.select).not.toHaveBeenCalled()
		expect(mocks.findFirst).not.toHaveBeenCalled()
	},
)
