import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fakeGoogleFonts } from '@/lib/certificate-names/fake-google-fonts'

const mocks = vi.hoisted(() => ({
	share: vi.fn(),
	image: vi.fn(),
	draw: vi.fn(),
}))

vi.mock('next/og', () => ({
	// Like the real one: a failure comes only once the bytes are read.
	ImageResponse: class {
		headers = new Headers({ 'x-from': 'picture' })
		constructor(element: React.ReactNode, options: { fonts: object[] }) {
			mocks.image(element, options)
		}
		arrayBuffer = async () => mocks.draw()
	},
}))
vi.mock('@/db', () => ({ db: {} }))
vi.mock('@/lib/certificates', () => ({}))
vi.mock('@/lib/workshops', () => ({}))
vi.mock('@/lib/subscriber-marketing/value-path-certificates', () => ({}))
vi.mock('@/lib/subscriber-marketing/value-path-certificate-shares', () => ({
	getPublicSkillsWorkflowCertificateShare: mocks.share,
}))

import { GET as certificate } from '@/app/api/certificates/route'
import { GET as sharePicture } from '@/app/certificates/[slug]/og/route'

const slug = 'opaque-public-certificate-slug-123'
const named = (learnerName: string) =>
	mocks.share.mockResolvedValue({
		slug,
		learnerName,
		courseName: 'AI Hero Skills Workflow',
		completedAt: new Date('2026-07-18T12:00:00.000Z'),
	})

beforeEach(() => {
	vi.clearAllMocks()
	vi.stubGlobal('fetch', vi.fn(fakeGoogleFonts))
	vi.spyOn(console, 'error').mockImplementation(() => {})
	mocks.draw.mockResolvedValue(new Uint8Array([1, 2, 3]).buffer)
	return () => {
		vi.unstubAllGlobals()
		vi.restoreAllMocks()
	}
})

const routes = {
	certificate: () =>
		certificate(
			new Request(`https://www.aihero.dev/api/certificates?share=${slug}`),
		),
	'share picture': () =>
		sharePicture(
			new Request(`https://www.aihero.dev/certificates/${slug}/og`),
			{ params: Promise.resolve({ slug }) },
		),
}

const room = {
	certificate: { size: 50, maxWidth: 700 },
	'share picture': { size: 72, maxWidth: 930 },
}

describe.each(Object.entries(routes))('the name on the %s', (which, get) => {
	const drawn = () => JSON.stringify(mocks.image.mock.calls[0]?.[0])

	it('stays text when the picture library can write it', async () => {
		named('Ada Lovelace')
		await get()
		expect(drawn()).toContain('"children":"Ada Lovelace"')
		expect(fetch).not.toHaveBeenCalled()
	})

	it('has one sign for a letter and its accent', async () => {
		named('Zoe\u0308 Νι\u0301κος')
		await get()
		expect(drawn()).toContain('"children":"Zo\u00eb Ν\u03afκος"')
	})

	it('comes with a font for every letter', async () => {
		named('Иван 王')
		await get()
		expect(drawn()).toContain('"children":"Иван 王"')
		expect(mocks.image.mock.calls[0]?.[1].fonts).toMatchObject([
			{ name: 'DM Sans Display' },
			{ name: 'Noto Sans JP 0' },
			{ name: 'Noto Sans 1' },
		])
	})

	it('has a picture for an emoji', async () => {
		named('Ada 🎉')
		await get()
		expect(drawn()).toContain('"src":"data:image/svg+xml;base64,')
	})

	it('is finished letters in a script that it can not write', async () => {
		named('محمد علي')
		await get()
		expect(drawn()).not.toContain('محمد')
		expect(drawn()).toContain('"type":"path"')
	})

	it('has the size of the text there, or less when it is too long', async () => {
		const { size, maxWidth } = room[which as keyof typeof room]
		const measure = async (name: string) => {
			mocks.image.mockClear()
			named(name)
			await get()
			const [, em, width] =
				drawn().match(
					/"fontSize":([\d.]+),"lineHeight":1}.*?"width":([\d.]+)/,
				) ?? []
			return { size: Number(em), width: Number(width) - 1.2 * Number(em) }
		}
		expect((await measure('محمد علي')).size).toBe(size)
		const long = await measure(Array(12).fill('محمد علي').join(' '))
		expect(long.size).toBeLessThan(size)
		expect(long.width).toBeCloseTo(maxWidth)
	})

	it('comes with the finished picture', async () => {
		named('Ada Lovelace')
		const response = await get()
		expect(response.headers.get('x-from')).toBe('picture')
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(
			new Uint8Array([1, 2, 3]),
		)
	})
})

describe('a failure is an error, not an empty file', () => {
	const notFound = () =>
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('Not found', { status: 404 })),
		)
	const failures = {
		'the picture fails': () => {
			named('Ada Lovelace')
			mocks.draw.mockRejectedValue(new Error('No picture'))
		},
		'the font of a script is missing': () => {
			named('علي')
			notFound()
		},
		'the picture of an emoji is missing': () => {
			named('Ada 🎉')
			vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
			vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ETIMEDOUT')))
		},
		'the font for a letter is missing': () => {
			named('王')
			notFound()
		},
	}
	it.each(Object.entries(failures))('when %s', async (_, fail) => {
		fail()
		expect((await routes.certificate()).status).toBe(500)
		// Next answers this with a 500.
		await expect(routes['share picture']()).rejects.toThrow()
	})
})
