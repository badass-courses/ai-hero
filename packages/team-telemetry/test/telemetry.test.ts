import { describe, expect, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'

import {
	assertCanReadTeam,
	formatTeamTelemetryCsv,
	isoWeekKey,
	renderWeeklyDigestEmail,
	WeeklyDigestMessage,
	TeamTelemetryNotFoundError,
	TeamTelemetryReport,
	type TelemetryPrincipal,
} from '../src/index.js'

const time = '2026-12-18T12:00:00.000Z'
const learner = {
	email: 'learner@example.test',
	name: 'First',
	redeemedAt: time,
	signedIn: true,
	lastActiveAt: null,
	lessonsCompleted: 2,
	openRequiredLessons: 5,
	completionPercent: 40,
	byModule: {
		alpha: { completed: 1, total: 2, percent: 50 },
		intro: { completed: 1, total: 3, percent: 33 },
	},
}
const report: TeamTelemetryReport = {
	schemaVersion: '2026-12-18.v1',
	pii: true,
	asOf: time,
	team: {
		teamId: 'pool',
		productId: 'course',
		productName: 'Course',
		organizationName: null,
		seatsBought: 2,
		seatsRedeemed: 1,
		seatsUnredeemed: 1,
	},
	modules: [
		{
			moduleId: 'm1',
			slug: 'intro',
			title: 'Introduction',
			requiredLessons: 3,
		},
		{ moduleId: 'm2', slug: 'alpha', title: 'Alpha', requiredLessons: 2 },
	],
	rows: [learner],
}

const fixed =
	'email,name,redeemed_at,signed_in,last_active_at,lessons_completed,open_required_lessons,completion_pct'
const prefix = `learner@example.test,First,${time},true,,2,5,40`
describe('team telemetry', () => {
	it('validates the version, PII flag and bounded percentages', () => {
		const valid = Schema.is(TeamTelemetryReport)
		expect(valid(report)).toBe(true)
		expect(valid({ ...report, schemaVersion: 'unknown' })).toBe(false)
		expect(valid({ ...report, pii: false })).toBe(false)
		expect(
			valid({ ...report, rows: [{ ...learner, completionPercent: 101 }] }),
		).toBe(false)
	})

	it('defaults to percent in curriculum order with CRLF and no BOM', () => {
		expect(formatTeamTelemetryCsv(report)).toBe(
			`${fixed},module_01_intro_pct,module_02_alpha_pct\r\n${prefix},33,50\r\n`,
		)
	})

	it('can emit ratios with a UTF-8 BOM or paired percent and ratio columns', () => {
		expect(
			formatTeamTelemetryCsv(report, { columnMode: 'ratio', includeBom: true }),
		).toBe(
			`\uFEFF${fixed},module_01_intro_ratio,module_02_alpha_ratio\r\n${prefix},1/3,1/2\r\n`,
		)
		expect(formatTeamTelemetryCsv(report, { columnMode: 'both' })).toBe(
			`${fixed},module_01_intro_pct,module_01_intro_ratio,module_02_alpha_pct,module_02_alpha_ratio\r\n${prefix},33,1/3,50,1/2\r\n`,
		)
	})

	it('keeps the header for empty teams and omits unavailable modules', () => {
		expect(formatTeamTelemetryCsv({ ...report, rows: [] })).toBe(
			`${fixed},module_01_intro_pct,module_02_alpha_pct\r\n`,
		)
		expect(formatTeamTelemetryCsv({ ...report, modules: [], rows: [] })).toBe(
			fixed + '\r\n',
		)
	})

	it('quotes commas, line breaks and doubled quotes, preserving Unicode and nulls', () => {
		const rows = [
			{ ...learner, email: null, name: 'Renée, "one"\r\ntwo', signedIn: false },
		]
		expect(formatTeamTelemetryCsv({ ...report, rows })).toContain(
			`\r\n,"Renée, ""one""\r\ntwo",${time},false,,`,
		)
	})

	it.each(['=', '+', '-', '@', '\t', '\r', '\n'])(
		'neutralizes %j before quoting',
		(start) => {
			const value = start + 'SUM(1,2)'
			const rows = [{ ...learner, email: value, name: value }]
			expect(formatTeamTelemetryCsv({ ...report, rows })).toContain(
				`\r\n"'${value}","'${value}",`,
			)
		},
	)
})

describe('full-team authorization', () => {
	const manager = {
		kind: 'team_manager',
		userId: 'user',
		managedTeamIds: ['pool'],
	} as const
	it.effect('accepts the managed pool', () =>
		assertCanReadTeam(manager, 'pool'),
	)

	it.effect('returns the same opaque failure without an explicit grant', () =>
		Effect.gen(function* () {
			const denied: TelemetryPrincipal[] = [
				manager,
				{ kind: 'seat_holder', userId: 'user', ownTeamIds: ['other'] },
				{ kind: 'operator_admin', actorId: 'actor' },
			]
			for (const principal of denied) {
				const error = yield* Effect.flip(assertCanReadTeam(principal, 'other'))
				expect(error).toBeInstanceOf(TeamTelemetryNotFoundError)
				expect(JSON.stringify(error)).not.toContain('other')
			}
		}),
	)
})

describe('weekly progress digest', () => {
	it.each([
		['2025-12-29T00:00:00Z', '2026-W01'],
		['2026-12-18T12:00:00Z', '2026-W51'],
		['2027-01-03T23:59:59Z', '2026-W53'],
		['2027-01-03T20:00:00-08:00', '2027-W01'],
	])('uses the UTC ISO week for %s', (instant, week) => {
		const date = new Date(instant)
		expect(isoWeekKey(date)).toBe(week)
		expect(date.getTime()).toBe(Date.parse(instant))
	})

	const options = {
		to: 'manager@example.test',
		weekKey: '2026-W51',
		columnMode: 'both',
		includeBom: true,
		teamPageUrl: 'https://example.test/team',
	} as const

	it('keeps the exact safe CSV in the attachment and only aggregates in the bodies', () => {
		const input = {
			...report,
			team: { ...report.team, organizationName: '<Studio & Co>' },
			rows: [
				{ ...learner, name: '=SUM(1,2)' },
				{ ...learner, name: 'Renée', completionPercent: 81 },
			],
		}
		const message = renderWeeklyDigestEmail(input, options)
		expect(Schema.is(WeeklyDigestMessage)(message)).toBe(true)
		expect(message.attachment.name).toBe('aihero-team-progress-2026-12-18.csv')
		const csv = Buffer.from(
			message.attachment.contentBase64,
			'base64',
		).toString('utf8')
		expect(csv).toBe(formatTeamTelemetryCsv(input, options))
		expect(csv).toContain(`\r\nlearner@example.test,"'=SUM(1,2)",`)
		expect(csv).toContain('Renée')
		expect(csv.startsWith('\uFEFF')).toBe(true)
		expect(csv.endsWith('33,1/3,50,1/2\r\n')).toBe(true)
		expect(message.htmlBody).toContain('&lt;Studio &amp; Co&gt;')
		for (const body of [message.textBody, message.htmlBody]) {
			expect(body).toContain('Course')
			expect(body).toContain('1 of 2 seats redeemed')
			expect(body).toContain('2 learners')
			expect(body).toContain('61%')
			expect(body).toContain(options.teamPageUrl)
			expect(body).not.toMatch(/@|Renée|SUM|redeemed_at/)
		}
	})

	it('omits an organization label derived from an email address', () => {
		const message = renderWeeklyDigestEmail(
			{
				...report,
				team: { ...report.team, organizationName: 'owner@example.test' },
			},
			options,
		)
		expect(message.htmlBody + message.textBody).not.toContain('@')
	})

	it('handles an empty team without an organization', () => {
		const message = renderWeeklyDigestEmail({ ...report, rows: [] }, options)
		expect(message.textBody).toContain('0 learners. Average completion: 0%')
		expect(message.htmlBody).not.toMatch(/null|NaN/)
	})
})
