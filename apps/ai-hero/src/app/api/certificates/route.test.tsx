import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	getPublicSkillsWorkflowCertificateShare: vi.fn(),
	checkSkillsWorkflowValuePathCertificateEligibility: vi.fn(),
	imageResponse: vi.fn(),
	readFile: vi.fn(),
	contentResourceFindFirst: vi.fn(),
	userFindFirst: vi.fn(),
	checkCertificateEligibility: vi.fn(),
	checkCohortCertificateEligibility: vi.fn(),
	contactFindFirst: vi.fn(),
	intentsFindMany: vi.fn(),
	delivery: vi.fn(),
}))

vi.mock('node:fs/promises', () => ({ readFile: mocks.readFile }))
vi.mock('next/og', () => ({
	ImageResponse: class {
		constructor(element: React.ReactNode, options: Record<string, any>) {
			mocks.imageResponse(element, options)
			return new Response('png', {
				headers: {
					'Content-Type': 'image/png',
					...(options.headers ?? {}),
				},
			})
		}
	},
}))
vi.mock('@/db', () => ({
	db: {
		query: {
			contentResource: { findFirst: mocks.contentResourceFindFirst },
			users: { findFirst: mocks.userFindFirst },
			contact: { findFirst: mocks.contactFindFirst },
			sideEffectIntent: { findMany: mocks.intentsFindMany },
		},
	},
}))
vi.mock('@/lib/certificates', () => ({
	checkCertificateEligibility: mocks.checkCertificateEligibility,
	checkCohortCertificateEligibility: mocks.checkCohortCertificateEligibility,
}))
vi.mock('@/lib/subscriber-marketing/value-path-certificates', async () => ({
	// The real detector, so route tests can't drift from production.
	isEmailAddress: (
		await vi.importActual<
			typeof import('@/lib/subscriber-marketing/value-path-certificates')
		>('@/lib/subscriber-marketing/value-path-certificates')
	).isEmailAddress,
	checkSkillsWorkflowValuePathCertificateEligibility:
		mocks.checkSkillsWorkflowValuePathCertificateEligibility,
	isSkillsWorkflowCertificateResource: (resource: string) =>
		resource === 'value-path:ai-hero-skills-workflow',
}))
vi.mock('@/lib/subscriber-marketing/value-path-certificate-shares', () => ({
	getPublicSkillsWorkflowCertificateShare:
		mocks.getPublicSkillsWorkflowCertificateShare,
}))

vi.mock('@/lib/subscriber-marketing/drovr-certificate-completion', () => ({
	readDrovrCertificateCompletion: mocks.delivery,
}))

import { GET } from './route'

beforeEach(() => {
	vi.resetAllMocks()
	mocks.contactFindFirst.mockResolvedValue({
		id: 'test-contact',
		name: 'Test Learner',
		email: 'learner@example.test',
	})
	mocks.intentsFindMany.mockResolvedValue([])
	mocks.delivery.mockResolvedValue({ status: 'not-completed' })
	mocks.readFile.mockResolvedValue(new Uint8Array([1, 2, 3]))
	mocks.getPublicSkillsWorkflowCertificateShare.mockResolvedValue({
		slug: 'opaque-public-certificate-slug-123',
		learnerName: 'Joel Hooks',
		courseName: 'AI Hero Skills Workflow',
		completedAt: new Date('2026-07-18T12:00:00.000Z'),
	})
})

describe('value-path certificate PNG', () => {
	const request = () =>
		new Request(
			'https://www.aihero.dev/api/certificates?resource=value-path%3Aai-hero-skills-workflow&user=test-contact',
		)
	async function useRealResolver() {
		const actual = await vi.importActual<
			typeof import('@/lib/subscriber-marketing/value-path-certificates')
		>('@/lib/subscriber-marketing/value-path-certificates')
		mocks.checkSkillsWorkflowValuePathCertificateEligibility.mockImplementation(
			actual.checkSkillsWorkflowValuePathCertificateEligibility,
		)
	}
	it.each(['legacy', 'drovr'])(
		'renders proven %s completion',
		async (source) => {
			await useRealResolver()
			if (source === 'legacy') {
				mocks.intentsFindMany.mockResolvedValue([
					{
						status: 'completed',
						completedAt: '2026-07-18T12:00:00Z',
						metadata: { emailResourceId: 'ai-hero-skills-workflow.email-6' },
					},
				])
				mocks.delivery.mockResolvedValue({ status: 'unavailable' })
			} else {
				mocks.delivery.mockResolvedValue({
					status: 'completed',
					completedAt: new Date('2026-07-18T12:00:00Z'),
				})
			}
			const response = await GET(request())
			expect(response.status).toBe(200)
			expect(response.headers.get('content-type')).toBe('image/png')
			expect(mocks.contentResourceFindFirst).not.toHaveBeenCalled()
			expect(mocks.userFindFirst).not.toHaveBeenCalled()
			expect(JSON.stringify(mocks.imageResponse.mock.calls[0]?.[0])).toContain(
				'July 18th, 2026',
			)
		},
	)
	it.each([
		['a real name containing @', 'Riley @ Acme', null, 'Riley @ Acme'],
		['an email-valued account name', 'Riley', 'other@example.test', 'Riley'],
	])('renders %s correctly', async (_, contactName, accountName, shown) => {
		await useRealResolver()
		mocks.contactFindFirst.mockResolvedValue({
			id: 'test-contact',
			userId: accountName ? 'test-user' : null,
			name: contactName,
			email: 'learner@example.test',
		})
		mocks.userFindFirst.mockResolvedValue(
			accountName ? { name: accountName } : undefined,
		)
		mocks.delivery.mockResolvedValue({
			status: 'completed',
			completedAt: new Date('2026-07-18T12:00:00Z'),
		})
		const response = await GET(request())
		expect(response.status).toBe(200)
		const rendered = JSON.stringify(mocks.imageResponse.mock.calls[0]?.[0])
		expect(rendered).toContain(shown)
		expect(rendered).not.toContain('@example.test')
	})
	it('never renders the email when the contact has no name', async () => {
		await useRealResolver()
		mocks.contactFindFirst.mockResolvedValue({
			id: 'test-contact',
			name: null,
			email: 'learner@example.test',
		})
		mocks.delivery.mockResolvedValue({
			status: 'completed',
			completedAt: new Date('2026-07-18T12:00:00Z'),
		})
		const response = await GET(request())
		expect(response.status).toBe(200)
		expect(
			JSON.stringify(mocks.imageResponse.mock.calls[0]?.[0]),
		).not.toContain('learner@example.test')
	})
	it.each([
		['value-path-not-complete', 422],
		['completion-evidence-unavailable', 503],
	])('maps %s to %s without rendering', async (reason, status) => {
		await useRealResolver()
		mocks.delivery.mockResolvedValue({
			status:
				reason === 'completion-evidence-unavailable'
					? 'unavailable'
					: 'not-completed',
		})
		const response = await GET(request())
		expect(response.status).toBe(status)
		expect(mocks.imageResponse).not.toHaveBeenCalled()
	})
})

describe('existing workshop and cohort certificates', () => {
	it.each(['workshop', 'cohort'])('preserves %s rendering', async (type) => {
		mocks.contentResourceFindFirst.mockResolvedValue({
			id: 'test-resource',
			type,
			fields: { title: 'Test Course' },
		})
		mocks.userFindFirst.mockResolvedValue({ name: 'Test Learner' })
		mocks.checkCertificateEligibility.mockResolvedValue({
			hasCompletedModule: true,
			date: new Date('2026-07-18T12:00:00Z'),
		})
		mocks.checkCohortCertificateEligibility.mockResolvedValue({
			hasCompletedCohort: true,
			date: new Date('2026-07-18T12:00:00Z'),
		})
		const response = await GET(
			new Request(
				'https://www.aihero.dev/api/certificates?resource=test-resource&user=test-user',
			),
		)
		expect(response.status).toBe(200)
		expect(response.headers.get('content-type')).toBe('image/png')
		expect(
			mocks.checkSkillsWorkflowValuePathCertificateEligibility,
		).not.toHaveBeenCalled()
		expect(
			type === 'cohort'
				? mocks.checkCohortCertificateEligibility
				: mocks.checkCertificateEligibility,
		).toHaveBeenCalledWith('test-resource', 'test-user')
	})
})

describe('a workshop that awards no certificate', () => {
	it('refuses the certificate even when every lesson is done', async () => {
		mocks.contentResourceFindFirst.mockResolvedValue({
			id: 'before-we-start',
			type: 'workshop',
			fields: { title: 'Before We Start', certificate: false },
		})
		mocks.userFindFirst.mockResolvedValue({ name: 'Test Learner' })
		mocks.checkCertificateEligibility.mockResolvedValue({
			hasCompletedModule: true,
			date: new Date('2026-07-18T12:00:00Z'),
		})
		const response = await GET(
			new Request(
				'https://www.aihero.dev/api/certificates?resource=before-we-start&user=test-user',
			),
		)
		expect(response.status).toBe(422)
	})
})

describe('public certificate PNG', () => {
	it('renders from the opaque share slug without reading contact identity', async () => {
		const response = await GET(
			new Request(
				'https://www.aihero.dev/api/certificates?share=opaque-public-certificate-slug-123&user=contact-must-not-leak&resource=value-path%3Aai-hero-skills-workflow',
			),
		)

		expect(response.status).toBe(200)
		expect(response.headers.get('content-type')).toBe('image/png')
		expect(mocks.getPublicSkillsWorkflowCertificateShare).toHaveBeenCalledWith(
			'opaque-public-certificate-slug-123',
		)
		expect(
			mocks.checkSkillsWorkflowValuePathCertificateEligibility,
		).not.toHaveBeenCalled()
		expect(mocks.contentResourceFindFirst).not.toHaveBeenCalled()
		expect(mocks.userFindFirst).not.toHaveBeenCalled()
		expect(
			JSON.stringify(mocks.imageResponse.mock.calls[0]?.[0]),
		).not.toContain('contact-must-not-leak')
	})

	it('sets a safe filename only for the explicit download affordance', async () => {
		const response = await GET(
			new Request(
				'https://www.aihero.dev/api/certificates?share=opaque-public-certificate-slug-123&download=1',
			),
		)

		expect(response.headers.get('content-disposition')).toBe(
			'attachment; filename="joel-hooks-skills-workflow-certificate.png"',
		)
	})
})

describe('the unauthenticated route never renders an email', () => {
	it.each(['workshop', 'cohort'])(
		'%s certificate for a learner with no name shows no address',
		async (type) => {
			mocks.contentResourceFindFirst.mockResolvedValue({
				id: 'test-resource',
				type,
				fields: { title: 'Test Course' },
			})
			mocks.userFindFirst.mockResolvedValue({
				id: 'test-user',
				name: null,
				email: 'learner@example.test',
			})
			mocks.checkCertificateEligibility.mockResolvedValue({
				hasCompletedModule: true,
				date: new Date('2026-07-18T12:00:00Z'),
			})
			mocks.checkCohortCertificateEligibility.mockResolvedValue({
				hasCompletedCohort: true,
				date: new Date('2026-07-18T12:00:00Z'),
			})
			const response = await GET(
				new Request(
					'https://www.aihero.dev/api/certificates?resource=test-resource&user=test-user',
				),
			)
			expect(response.status).toBe(200)
			expect(
				JSON.stringify(mocks.imageResponse.mock.calls[0]?.[0]),
			).not.toContain('learner@example.test')
		},
	)

	it.each([
		['quoted local part', '"Riley Castine"@example.test'],
		['quoted local part with escaped quotes', '"Riley \\"Ace\\" Castine"@example.test'],
		['IPv6 address literal', 'learner@[IPv6:2001:db8::1]'],
		['IPv4 address literal', 'learner@[192.0.2.1]'],
		['padded', '  other@example.test  '],
	])(
		'value-path certificate never renders an email-valued learner name (%s)',
		async (_, learnerName) => {
			mocks.checkSkillsWorkflowValuePathCertificateEligibility.mockResolvedValue(
				{
					eligible: true,
					resourceIdOrSlug: 'value-path:ai-hero-skills-workflow',
					contactId: 'test-contact',
					learnerName,
					learnerEmail: 'learner@example.test',
					completedAt: new Date('2026-07-18T12:00:00Z'),
				},
			)
			const response = await GET(
				new Request(
					'https://www.aihero.dev/api/certificates?resource=value-path%3Aai-hero-skills-workflow&user=test-contact',
				),
			)
			expect(response.status).toBe(200)
			const rendered = JSON.stringify(mocks.imageResponse.mock.calls.at(-1)?.[0])
			// Search for the JSON-escaped form: a quoted address serialises with
			// escaped quotes, so the raw string would never match even if rendered.
			const escaped = JSON.stringify(learnerName.trim()).slice(1, -1)
			expect(rendered).not.toContain(escaped)
			expect(rendered).not.toContain(learnerName.trim().split('@').at(-1))
			expect(rendered).not.toContain('learner@example.test')
		},
	)

	it.each(['Riley @Acme.com', 'Riley@ Acme.com', 'Riley @ Acme'])(
		'value-path certificate keeps the spaced-@ display name %s',
		async (learnerName) => {
			mocks.checkSkillsWorkflowValuePathCertificateEligibility.mockResolvedValue(
				{
					eligible: true,
					resourceIdOrSlug: 'value-path:ai-hero-skills-workflow',
					contactId: 'test-contact',
					learnerName,
					learnerEmail: 'learner@example.test',
					completedAt: new Date('2026-07-18T12:00:00Z'),
				},
			)
			const response = await GET(
				new Request(
					'https://www.aihero.dev/api/certificates?resource=value-path%3Aai-hero-skills-workflow&user=test-contact',
				),
			)
			expect(response.status).toBe(200)
			expect(
				JSON.stringify(mocks.imageResponse.mock.calls.at(-1)?.[0]),
			).toContain(JSON.stringify(learnerName).slice(1, -1))
		},
	)

	it('the escaped search would catch a rendered quoted address', async () => {
		// Control for the suppression tests above: the same search finds a
		// quoted address when it is rendered as plain text.
		const name = '"Riley \\"Ace\\" Castine"@example.test'
		const rendered = JSON.stringify({ props: { children: name } })
		expect(rendered).toContain(JSON.stringify(name).slice(1, -1))
	})

	it('value-path certificate for a contact with no name shows no address', async () => {
		mocks.checkSkillsWorkflowValuePathCertificateEligibility.mockResolvedValue({
			eligible: true,
			resourceIdOrSlug: 'value-path:ai-hero-skills-workflow',
			contactId: 'test-contact',
			learnerName: null,
			learnerEmail: 'learner@example.test',
			completedAt: new Date('2026-07-18T12:00:00Z'),
		})
		const response = await GET(
			new Request(
				'https://www.aihero.dev/api/certificates?resource=value-path%3Aai-hero-skills-workflow&user=test-contact',
			),
		)
		expect(response.status).toBe(200)
		const rendered = JSON.stringify(mocks.imageResponse.mock.calls[0]?.[0])
		// A real certificate rendered (title present), with the name slot empty
		// rather than the address.
		expect(rendered).toContain('AI Hero Skills Workflow')
		expect(rendered).not.toContain('learner@example.test')
		expect(rendered).not.toContain('example.test')
	})
})
