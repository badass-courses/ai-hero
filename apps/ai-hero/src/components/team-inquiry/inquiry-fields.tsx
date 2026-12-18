import * as React from 'react'
import { TYPE } from '@/components/landing/type'

import { countries } from './countries'
import type { InquiryProduct } from './team-inquiry-schema'

const control =
	'bg-card text-card-foreground border-input focus-visible:ring-ring block min-h-12 w-full min-w-0 rounded-[9px] border px-3 py-2 focus-visible:ring-2'
const field = TYPE.meta + ' grid min-w-0 gap-2'
export const choice = TYPE.meta + ' flex min-h-11 items-center gap-3'

export function Field({
	label,
	name,
	...props
}: React.ComponentProps<'input'> & { label: string; name: string }) {
	return (
		<label className={field}>
			{label}
			<input
				className={control}
				id={name}
				name={name}
				{...props}
				required={props.required ?? true}
			/>
		</label>
	)
}

function Select({
	label,
	name,
	options,
	required = true,
	...props
}: React.ComponentProps<'select'> & {
	label: string
	name: string
	options: Record<string, string>
}) {
	return (
		<label className={field}>
			{label}
			<select
				id={name}
				name={name}
				className={control}
				required={required}
				defaultValue=""
				{...props}
			>
				{!props.defaultValue && (
					<option value="">{required ? 'Choose one' : 'No preference'}</option>
				)}
				{Object.entries(options).map(([value, text]) => (
					<option key={value} value={value}>
						{text}
					</option>
				))}
			</select>
		</label>
	)
}

function Choices({
	name,
	label,
	options,
	defaults = [],
}: {
	name: string
	label: string
	options: Record<string, string>
	defaults?: readonly string[]
}) {
	return (
		<fieldset>
			<legend className={TYPE.meta}>{label}</legend>
			{Object.entries(options).map(([value, text]) => (
				<label key={value} className={choice}>
					<input
						type="checkbox"
						name={name}
						value={value}
						defaultChecked={defaults.includes(value)}
					/>
					{text}
				</label>
			))}
		</fieldset>
	)
}

const reports = { web_dashboard: 'Web dashboard', weekly_csv: 'Weekly CSV' }
const timelines = {
	this_month: 'This month',
	'1_to_3_months': 'In 1 to 3 months',
}

export function SeatFields({
	products,
	partnerPage,
}: {
	products: readonly InquiryProduct[]
	partnerPage: boolean
}) {
	return (
		<>
			<Select
				label="How can we help?"
				name="requestKind"
				defaultValue="quote"
				options={{
					quote: 'Get a quote',
					invoice: 'Request an invoice',
					question: 'Ask a question',
				}}
			/>
			<Field
				label="How many people need seats?"
				name="learnerSeats"
				type="number"
				min={1}
				max={10000}
				step={1}
			/>
			<Choices
				label="Which courses are you interested in?"
				name="products"
				defaults={products}
				options={{
					ai_coding_crash_course: 'AI Coding Crash Course',
					software_factories: partnerPage
						? 'Building software with AI agents'
						: 'Software Factories',
					ai_coding_completed_cohort: 'AI Coding for Real Engineers',
					bundle_cc_plus_sf: partnerPage
						? 'Both the Crash Course and the AI agents course'
						: 'Crash Course and Software Factories bundle',
					unsure: 'Help me choose',
				}}
			/>
			<Select
				name="reportingNeed"
				label="How would you like to track progress?"
				defaultValue="web_dashboard"
				options={{ ...reports, none: 'No reports needed' }}
			/>
			<Select
				name="paymentPreference"
				label="Payment preference (optional)"
				required={false}
				options={{
					card: 'Card',
					invoice_due_on_receipt: 'Invoice due on receipt',
					invoice_net_30: 'Net 30 invoice',
					po_required: 'Purchase order required',
				}}
			/>
		</>
	)
}

export function LicenseFields() {
	return (
		<>
			<Select
				name="seatTier"
				label="How many seats are you considering?"
				options={{
					100: '100',
					250: '250',
					500: '500',
					'500_plus': 'More than 500',
				}}
			/>
			<Field
				name="estimatedSeats"
				label="Estimated number of learners (optional)"
				type="number"
				min={1}
				step={1}
				required={false}
			/>
			<Select
				name="targetTimeline"
				label="When would you like to start?"
				options={{
					...timelines,
					quarter_plus: 'In more than 3 months',
					exploring: 'Just exploring',
				}}
			/>
			<Select
				name="reportingNeed"
				label="How would you like to track progress?"
				options={{
					...reports,
					data_lake_or_api: 'Data lake or API',
					not_needed: 'No reports needed',
				}}
			/>
			<label className={choice}>
				<input type="checkbox" name="curriculumInputInterest" />
				We’d like to share our workflows to help shape future courses.
			</label>
			<Choices
				name="procurementRequirements"
				label="What does your purchasing team need? (optional)"
				options={{
					po: 'Purchase order',
					vendor_portal: 'Vendor portal',
					security_review: 'Security review',
					msa_or_nda: 'MSA or NDA',
				}}
			/>
		</>
	)
}

export function TrainingFields() {
	const [location, setLocation] = React.useState('')
	return (
		<>
			<Select
				name="companyCountryIso"
				label="Company country"
				options={countries}
			/>
			<Select
				name="deliveryLocation"
				label="Where will the training take place?"
				onChange={(e) => setLocation(e.target.value)}
				options={{
					same_as_company: 'In the company country',
					remote: 'Online',
					other_country: 'In another country',
				}}
			/>
			{location === 'other_country' && (
				<Select
					name="deliveryCountryIso"
					label="Training country"
					options={countries}
				/>
			)}
			<Select
				name="learnerCountBand"
				label="How many people will attend?"
				options={{
					'1-9': '1 to 9',
					'10-25': '10 to 25',
					'26-50': '26 to 50',
					'51-100': '51 to 100',
					'101+': '101 or more',
				}}
			/>
			{location === 'remote' ? (
				<input type="hidden" name="deliveryFormat" value="remote" />
			) : (
				<Select
					name="deliveryFormat"
					label="Preferred training format"
					options={{ onsite: 'On site', remote: 'Remote', either: 'Either' }}
				/>
			)}
			<Select
				name="targetTimeline"
				label="When would you like to start?"
				options={{ ...timelines, later: 'Later', not_sure: 'Not sure yet' }}
			/>
		</>
	)
}

export function TrainingDetails() {
	const [other, setOther] = React.useState(false)
	return (
		<>
			<Choices
				name="topics"
				label="What would you like to cover?"
				options={{
					ai_coding_workflow: 'AI coding workflows',
					software_factories: 'Building software with AI agents',
					evals_and_specs: 'Evals and specifications',
					llm_fundamentals: 'LLM fundamentals',
					other: 'Another topic',
				}}
			/>
			<Select
				name="partnerPreference"
				label="Do you have a preferred training partner?"
				defaultValue="no_preference"
				onChange={(e) => setOther(e.target.value === 'other')}
				options={{
					no_preference: 'No preference',
					inovex: 'inovex',
					this_dot_labs: 'This Dot Labs',
					other: 'Another partner',
				}}
			/>
			{other && (
				<Field
					name="partnerPreferenceName"
					label="Partner name (optional)"
					required={false}
				/>
			)}
			<label className={choice}>
				<input type="checkbox" name="openToSelfPacedSeats" />
				We’re also open to self-paced seats.
			</label>
		</>
	)
}

export function EventFields() {
	const [inPerson, setInPerson] = React.useState(false)
	const [date, setDate] = React.useState('')
	return (
		<>
			<Select
				name="engagementKind"
				label="What are you planning?"
				options={{
					public_conference: 'Public conference',
					corporate_internal_talk: 'Internal company talk',
					advisory_or_curriculum_partner: 'Advisory or curriculum partnership',
					podcast_or_media: 'Podcast or media appearance',
				}}
			/>
			<Field
				type="date"
				name="eventDate"
				label="Event date (leave blank if flexible)"
				required={false}
				onChange={(e) => setDate(e.target.value)}
			/>
			{date && (
				<Field
					type="date"
					name="eventDateEnd"
					label="End date for a multi-day event (optional)"
					min={date}
					required={false}
				/>
			)}
			<Select
				name="format"
				label="How will people join?"
				onChange={(e) => setInPerson(e.target.value === 'in_person')}
				options={{ in_person: 'In person', remote: 'Online' }}
			/>
			{inPerson && (
				<>
					<Select
						name="eventCountryIso"
						label="Event country"
						options={countries}
					/>
					<Field name="eventCity" label="City (optional)" required={false} />
				</>
			)}
		</>
	)
}

export function EventDetails({ inPerson }: { inPerson: boolean }) {
	const [paid, setPaid] = React.useState(false)
	return (
		<>
			<Select
				name="expectedAudienceSize"
				label="How many people do you expect?"
				options={{
					under_100: 'Under 100',
					'100_to_300': '100 to 300',
					'300_to_799': '300 to 799',
					'800_plus': '800 or more',
				}}
			/>
			<label className={choice}>
				<input name="publicVideoPublished" type="checkbox" />
				We’ll share the recording publicly.
			</label>
			<Select
				name="budgetBand"
				label="What does your budget cover?"
				onChange={(e) => setPaid(e.target.value === 'fee')}
				options={{
					unpaid: 'No budget',
					travel_and_expenses_only: 'Travel and expenses only',
					fee: 'A speaking or project fee',
				}}
			/>
			{paid && (
				<Field
					name="fee"
					label="Approximate fee in USD"
					type="number"
					min={1}
					step={1}
				/>
			)}
			{inPerson && (
				<Select
					name="travelAndLodgingCovered"
					label="Can you cover travel and lodging? (optional)"
					required={false}
					options={{ yes: 'Yes', no: 'No', negotiable: 'Let’s discuss' }}
				/>
			)}
			<Field
				name="eventOrOrgUrl"
				label="Event or organization website (optional)"
				type="url"
				required={false}
			/>
		</>
	)
}

export function ContactFields({ invoice }: { invoice: boolean }) {
	return (
		<>
			<Field name="name" label="Name" autoComplete="name" maxLength={160} />
			<Field
				name="email"
				label="Email"
				type="email"
				autoComplete="email"
				maxLength={254}
			/>
			<Field
				name="companyName"
				label="Company or organization"
				autoComplete="organization"
				maxLength={160}
			/>
			{!invoice && (
				<Field
					name="roleTitle"
					label="Role (optional)"
					autoComplete="organization-title"
					maxLength={160}
					required={false}
				/>
			)}
			<label className={field}>
				Anything else we should know? (optional)
				<textarea
					className={control}
					name="message"
					id="message"
					rows={4}
					maxLength={5000}
				/>
			</label>
		</>
	)
}
