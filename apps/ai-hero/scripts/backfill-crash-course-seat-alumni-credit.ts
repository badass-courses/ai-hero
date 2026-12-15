// DATABASE_URL only. Use a read-only credential for the default dry run.
// Apply requires a writer credential and the eligible count from desk review.
import {
	getCrashCourseAlumniEntitlementType,
	grantCrashCourseSeatAlumniCredit,
	planCrashCourseSeatAlumniBackfill,
	verifyCrashCourseAlumniCatalog,
} from '../src/lib/crash-course-seat-alumni-credit'

async function main() {
	const args = process.argv.slice(2)
	const expected = args[2] ?? ''
	const apply =
		args.length === 3 &&
		args[0] === '--apply' &&
		args[1] === '--expect-eligible' &&
		/^(0|[1-9]\d*)$/.test(expected) &&
		Number.isSafeInteger(Number(expected))
	if (args.length && !apply) {
		console.error(
			'Usage: backfill-crash-course-seat-alumni-credit.ts [--apply --expect-eligible COUNT]',
		)
		process.exitCode = 1
		return
	}

	const { db, closeDatabasePool } = await import('../src/db/client')
	try {
		const entitlementType = await getCrashCourseAlumniEntitlementType(db)
		if (!entitlementType || !(await verifyCrashCourseAlumniCatalog(db))) {
			console.error(
				'Expected Crash Course alumni coupons or entitlement type not found; nothing written.',
			)
			process.exitCode = 1
			return
		}
		const { candidates, counts } = await planCrashCourseSeatAlumniBackfill(
			db,
			entitlementType,
		)
		if (!apply) {
			console.log(JSON.stringify(counts))
			return
		}
		if (counts.eligible !== 0 && counts.eligible !== Number(expected)) {
			console.log(JSON.stringify({ ...counts, created: 0 }))
			console.error(
				'Eligible count changed; review a fresh dry run before applying.',
			)
			process.exitCode = 1
			return
		}
		let created = 0
		try {
			// Bound concurrent database writes and wait for each batch before the next.
			for (let offset = 0; offset < candidates.length; offset += 20) {
				const results = await Promise.allSettled(
					candidates.slice(offset, offset + 20).map(async (seat) => {
						if (
							await grantCrashCourseSeatAlumniCredit(
								db,
								{ mode: 'backfill', seat },
								entitlementType,
							)
						)
							created++
					}),
				)
				if (results.some((result) => result.status === 'rejected'))
					throw new Error('Batch failed')
			}
		} finally {
			console.log(JSON.stringify({ ...counts, created }))
		}
	} finally {
		await closeDatabasePool()
	}
}

main().catch(() => {
	// Driver errors can contain SQL parameters. Never print the raw error.
	console.error(
		'Seat alumni backfill did not finish. Check DATABASE_URL and rerun the dry run before applying again.',
	)
	process.exitCode = 1
})
