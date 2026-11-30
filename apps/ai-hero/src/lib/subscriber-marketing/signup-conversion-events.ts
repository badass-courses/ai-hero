const DAY_MS = 86_400_000
// About 4.7 days for 17,958 requests at 40 sweep reads per 15 minutes.
// Backoff and incomplete coverage can make older dates provisional too.
export function skillsConfirmationCoverage(now = new Date()) {
	const today = new Date(now)
	today.setUTCHours(0, 0, 0, 0)
	return {
		provisionalFrom: new Date(today.getTime() - 5 * DAY_MS).toISOString(),
		provisionalReason:
			'Latest sweep may be incomplete; rate limits can delay older dates too.',
		confirmationBasis:
			'Still confirmed when read; provider confirmation time when present, otherwise DOI request day.',
	}
}

export const SKILLS_NEWSLETTER_CONFIRMED = 'skills-newsletter.confirmed'

export const SKILLS_SIGNUP_CONVERSION_EVENTS = [
	'skills-newsletter.subscribed',
	SKILLS_NEWSLETTER_CONFIRMED,
]
