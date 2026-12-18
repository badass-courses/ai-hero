'use client'

import * as React from 'react'
import { WORKSHOP_CTA_BUTTON } from '@/app/(content)/workshops/_components/workshop-cta-button'
import { TYPE } from '@/components/landing/type'

import {
	ContactFields,
	EventDetails,
	EventFields,
	Field,
	LicenseFields,
	SeatFields,
	TrainingDetails,
	TrainingFields,
	choice,
} from './inquiry-fields'
import { sendTeamInquiry } from './team-inquiry-actions'
import {
	CRASH_COURSE_TEAM_INVOICE_SOURCE,
	MAX_TEAM_INVOICE_SEATS,
	MIN_TEAM_INVOICE_SEATS,
	teamInquirySchema,
	type InquiryIntent,
	type InquiryProduct,
} from './team-inquiry-schema'

const labels = {
	self_paced_seats: 'Team Seats',
	org_license: 'Annual Org License',
	partner_live_training: 'Live Partner Training',
	bespoke_matt_or_speaking: 'Speaking / Events',
} satisfies Record<InquiryIntent, string>
const allIntents = [
	'self_paced_seats',
	'org_license',
	'partner_live_training',
	'bespoke_matt_or_speaking',
] as const satisfies readonly InquiryIntent[]

function feeBand(fee: number) {
	if (fee < 25000) return 'under_25k'
	if (fee < 50000) return '25k_to_50k'
	if (fee < 75000) return '50k_to_75k'
	return '75k_plus'
}

function readPayload(
	data: FormData,
	inquiryIntent: InquiryIntent,
	invoice: boolean,
) {
	if (invoice)
		return {
			inquiryIntent: 'self_paced_seats',
			requestKind: 'invoice',
			products: ['ai_coding_crash_course'],
			learnerSeats: Number(data.get('invoiceSeatCount')),
		}
	const fields = Object.fromEntries(
		[...data].filter(([, value]) => value !== ''),
	)
	switch (inquiryIntent) {
		case 'self_paced_seats':
			return {
				...fields,
				inquiryIntent,
				products: data.getAll('products'),
				learnerSeats: Number(fields.learnerSeats),
			}
		case 'org_license':
			return {
				...fields,
				inquiryIntent,
				estimatedSeats: fields.estimatedSeats
					? Number(fields.estimatedSeats)
					: undefined,
				curriculumInputInterest: data.has('curriculumInputInterest'),
				procurementRequirements: data.getAll('procurementRequirements'),
			}
		case 'partner_live_training':
			return {
				...fields,
				inquiryIntent,
				topics: data.getAll('topics'),
				openToSelfPacedSeats: data.has('openToSelfPacedSeats'),
			}
		case 'bespoke_matt_or_speaking':
			return {
				...fields,
				inquiryIntent,
				eventDate: fields.eventDate || 'flexible',
				publicVideoPublished: data.has('publicVideoPublished'),
				budgetBand:
					fields.budgetBand === 'fee'
						? feeBand(Number(fields.fee))
						: fields.budgetBand,
			}
	}
}

type Props = {
	location: string
	source?: string
	defaultIntent?: InquiryIntent
	allowedIntents?: readonly [InquiryIntent, ...InquiryIntent[]]
	defaultProducts?: readonly InquiryProduct[]
}

export function TeamInquiryForm({
	location,
	source,
	defaultIntent = 'self_paced_seats',
	allowedIntents,
	defaultProducts = [],
}: Props) {
	const invoice = source === CRASH_COURSE_TEAM_INVOICE_SOURCE
	const intents = allowedIntents ?? allIntents
	const [intent, setIntent] = React.useState(
		intents.includes(defaultIntent) ? defaultIntent : intents[0],
	)
	const [timestamp] = React.useState(() => new Date().toISOString())
	const [step, setStep] = React.useState(0)
	const [inPerson, setInPerson] = React.useState(false)
	const [sent, setSent] = React.useState(false)
	const [sending, setSending] = React.useState(false)
	const [error, setError] = React.useState<string>()
	const heading = React.useRef<HTMLHeadingElement>(null)
	const previousStep = React.useRef(step)
	const contacts = <ContactFields invoice={invoice} />
	const steps = invoice
		? [
				<>
					<Field
						name="invoiceSeatCount"
						label="Seats (at least 2)"
						type="number"
						min={MIN_TEAM_INVOICE_SEATS}
						max={MAX_TEAM_INVOICE_SEATS}
						step={1}
						required
					/>
					{contacts}
				</>,
			]
		: {
				self_paced_seats: [
					<SeatFields
						key="courses"
						products={defaultProducts}
						partnerPage={source === 'training-partners'}
					/>,
					contacts,
				],
				org_license: [<LicenseFields key="license" />, contacts],
				partner_live_training: [
					<TrainingFields key="training" />,
					<TrainingDetails key="topics" />,
					contacts,
				],
				bespoke_matt_or_speaking: [
					<EventFields key="event" />,
					<EventDetails key="audience" inPerson={inPerson} />,
					contacts,
				],
			}[intent]
	const last = step === steps.length - 1

	React.useEffect(() => {
		if (previousStep.current !== step) heading.current?.focus()
		previousStep.current = step
	}, [step])

	async function submit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (sending) return
		setError(undefined)
		const data = new FormData(event.currentTarget)
		if (!last) {
			if (intent === 'self_paced_seats' && !data.has('products'))
				return setError('Choose at least one course or select Help me choose.')
			if (
				intent === 'partner_live_training' &&
				step === 1 &&
				!data.has('topics')
			)
				return setError('Choose at least one topic.')
			setInPerson(data.get('format') === 'in_person')
			setStep(step + 1)
			return
		}
		if (Date.now() - Date.parse(timestamp) < 3000)
			return setError('Please wait a few seconds and try again.')
		const result = teamInquirySchema.safeParse({
			contact: {
				name: data.get('name'),
				email: data.get('email'),
				companyName: data.get('companyName'),
				roleTitle: data.get('roleTitle') || undefined,
			},
			message: data.get('message') || undefined,
			website: data.get('website'),
			timestamp,
			context: { url: location, source },
			payload: readPayload(data, intent, invoice),
		})
		if (!result.success) {
			const issue = result.error.issues[0]
			if (issue?.path[0] === 'payload') setStep(0)
			return setError(issue?.message || 'Please check your answers.')
		}
		setSending(true)
		try {
			const response = await sendTeamInquiry(result.data)
			if (response.error) setError(response.error)
			else setSent(true)
		} catch {
			setError('Unable to send inquiry. Please try again.')
		} finally {
			setSending(false)
		}
	}

	if (sent)
		return (
			<p role="status" className={TYPE.body}>
				Thanks for your interest! We’ll be in touch soon.
			</p>
		)
	return (
		<form className="grid min-w-0 gap-5" onSubmit={submit}>
			<input type="hidden" name="timestamp" value={timestamp} readOnly />
			<label
				className="absolute -left-[9999px] h-0 w-0 opacity-0"
				aria-hidden="true"
			>
				Website
				<input name="website" tabIndex={-1} autoComplete="off" />
			</label>
			{!invoice && (
				<>
					{step === 0 && intents.length > 1 && (
						<fieldset>
							<legend className={TYPE.cardTitle}>What do you need?</legend>
							<div className="mt-2 grid gap-2 desk:grid-cols-2">
								{intents.map((value) => (
									<label
										key={value}
										className={
											choice +
											' cursor-pointer rounded-[9px] border border-input px-3 has-checked:bg-muted has-checked:border-primary'
										}
									>
										<input
											type="radio"
											name="inquiryIntent"
											value={value}
											checked={intent === value}
											onChange={() => {
												setIntent(value)
												setError(undefined)
											}}
										/>
										{labels[value]}
									</label>
								))}
							</div>
						</fieldset>
					)}
					<h3 className={TYPE.cardTitle} tabIndex={-1} ref={heading}>
						Step {step + 1} of {steps.length} ·{' '}
						{last
							? 'How can we reach you?'
							: step === 0
								? labels[intent]
								: intent === 'partner_live_training'
									? 'Topics and partners'
									: 'Audience and budget'}
					</h3>
				</>
			)}
			{steps.map((fields, index) => (
				<fieldset
					key={intent + index}
					className="min-w-0"
					hidden={index !== step}
					disabled={index > step || sending}
				>
					<div className="grid min-w-0 gap-4">{fields}</div>
				</fieldset>
			))}
			{error && (
				<p role="alert" className={TYPE.meta + ' text-destructive'}>
					{error}
				</p>
			)}
			<div className="flex gap-3">
				{step > 0 && (
					<button
						type="button"
						className={TYPE.meta + ' border-input rounded-[9px] border px-5'}
						disabled={sending}
						onClick={() => {
							setStep(step - 1)
							setError(undefined)
						}}
					>
						Back
					</button>
				)}
				<button
					type="submit"
					className={
						WORKSHOP_CTA_BUTTON +
						' min-h-[50px] flex-1 focus-visible:ring-2 focus-visible:ring-ring'
					}
					disabled={sending}
				>
					{sending
						? 'Sending...'
						: !last
							? 'Continue'
							: invoice
								? 'Request team invoice'
								: 'Send inquiry'}
				</button>
			</div>
		</form>
	)
}
