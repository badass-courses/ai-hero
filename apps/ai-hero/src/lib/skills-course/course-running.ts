// drovr packages/journey-value-path/src/machine.ts:263–346, 889–906,
// 912–981. The last step has no waiting state. Entry has not passed
// the send gate yet, so it cannot promise a lesson or prove an ending.
export function coursePhase(state: string): 'live' | 'ended' | undefined {
	if (['completed', 'unsubscribed', 'blocked', 'undeliverable'].includes(state))
		return 'ended'
	if (
		/^(?:email[0-6]|teamEmail[1-6])\.(?:pending|waiting)$/.test(state) ||
		/^(?:email7|teamEmail7)\.pending$/.test(state)
	)
		return 'live'
	return undefined
}

/** A missing timer or a send stuck for an hour cannot promise more mail. */
export function courseStepIsCurrent(dueAt?: string) {
	return Date.parse(dueAt ?? '') > Date.now() - 60 * 60 * 1000
}
