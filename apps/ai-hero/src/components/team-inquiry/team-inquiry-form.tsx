'use client'

import * as React from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { CheckIcon, XCircleIcon } from 'lucide-react'
import { WORKSHOP_CTA_BUTTON } from '@/app/(content)/workshops/_components/workshop-cta-button'
import { useForm } from 'react-hook-form'

import {
	Button,
	Form,
	Input,
	Label,
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
	Textarea,
} from '@coursebuilder/ui'
import Spinner from '@coursebuilder/ui/primitives/spinner'
import { cn } from '@coursebuilder/ui/utils/cn'

import { sendTeamInquiry } from './team-inquiry-actions'
import {
	CRASH_COURSE_TEAM_INVOICE_SOURCE,
	MAX_TEAM_INVOICE_SEATS,
	MIN_TEAM_INVOICE_SEATS,
	getTeamInquirySchema,
	type TeamInquiryFormValues,
} from './team-inquiry-schema'

const SuccessMessage = ({ message }: { message: string }) => (
	<div
		aria-live="polite"
		className="bg-background text-foreground flex flex-wrap items-center justify-center rounded px-5 py-4 text-center text-sm font-semibold"
	>
		<CheckIcon className="mr-1 h-4 w-4" aria-hidden="true" />{' '}
		<span>{message}</span>
	</div>
)

const ErrorMessage = ({ children }: React.PropsWithChildren) => (
	<div
		aria-live="polite"
		className="bg-destructive text-destructive-foreground flex items-center justify-center rounded-md px-5 py-3 font-medium leading-tight"
	>
		<XCircleIcon className="mr-2 h-6 w-6" aria-hidden="true" /> Error:{' '}
		{children}
	</div>
)

export const TeamInquiryForm: React.FC<{
	location: string
	/**
	 * Names the product the inquiry is about in the email Joel reads, e.g. a
	 * workshop slug. Defaults to "Direct" on the server.
	 */
	source?: string
}> = ({ location, source }) => {
	const isCrashCourseTeamInvoice = source === CRASH_COURSE_TEAM_INVOICE_SOURCE
	const [isSubmitted, setIsSubmitted] = React.useState(false)
	const [error, setError] = React.useState<string>()

	const form = useForm<TeamInquiryFormValues>({
		resolver: zodResolver(getTeamInquirySchema(source)),
		defaultValues: {
			name: '',
			email: '',
			companyName: '',
			...(!isCrashCourseTeamInvoice ? { teamSize: '1-10' } : {}),
			message: '',
			...(source === 'training-partners' ? { country: '' } : {}),
			website: '',
			timestamp: new Date().toISOString(),
		},
	})

	const onSubmit = async (values: TeamInquiryFormValues) => {
		// Check if submission is too fast (less than 3 seconds)
		const submissionTime = new Date()
		const startTime = new Date(values.timestamp)
		const timeDiff = submissionTime.getTime() - startTime.getTime()

		if (timeDiff < 3000) {
			setError('Please try again')
			return
		}

		const result = await sendTeamInquiry({
			...values,
			context: {
				url: location,
				source,
			},
		})

		if (result.error) {
			setError(result.error)
		} else {
			setIsSubmitted(true)
			form.reset({
				...form.formState.defaultValues,
				timestamp: new Date().toISOString(),
			})
		}
	}

	return (
		<Form {...form}>
			<form
				onSubmit={form.handleSubmit(onSubmit)}
				className="flex flex-col space-y-5"
			>
				<input type="hidden" {...form.register('timestamp')} />

				{/* Honeypot field - visually hidden but available to bots */}
				<div className="absolute left-[-9999px] top-[-9999px] h-0 w-0 opacity-0">
					<Label htmlFor="website">Website</Label>
					<Input
						{...form.register('website')}
						id="website"
						type="text"
						tabIndex={-1}
					/>
				</div>

				<div className="grid gap-5 md:grid-cols-2">
					<div className="space-y-2">
						<Label htmlFor="name">Name</Label>
						<Input {...form.register('name')} id="name" />
					</div>
					<div className="space-y-2">
						<Label htmlFor="email">Email</Label>
						<Input {...form.register('email')} id="email" type="email" />
					</div>
					<div className="space-y-2">
						<Label htmlFor="companyName">Company Name</Label>
						<Input {...form.register('companyName')} id="companyName" />
					</div>
					{!isCrashCourseTeamInvoice && (
						<div className="space-y-2">
							<Label htmlFor="teamSize">Team Size</Label>
							<Select
								onValueChange={(value) =>
									form.setValue(
										'teamSize',
										value as TeamInquiryFormValues['teamSize'],
									)
								}
								value={form.watch('teamSize')}
							>
								<SelectTrigger id="teamSize">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="1-10">1-10 employees</SelectItem>
									<SelectItem value="11-50">11-50 employees</SelectItem>
									<SelectItem value="51-200">51-200 employees</SelectItem>
									<SelectItem value="201+">201+ employees</SelectItem>
								</SelectContent>
							</Select>
						</div>
					)}
				</div>

				{source === 'training-partners' && (
					<>
						<div className="space-y-2">
							<Label htmlFor="country">Country</Label>
							<Input
								{...form.register('country')}
								id="country"
								autoComplete="country-name"
								required
								aria-invalid={!!form.formState.errors.country}
								aria-describedby={
									form.formState.errors.country ? 'country-error' : undefined
								}
							/>
							{form.formState.errors.country && (
								<p id="country-error" role="alert" className="text-destructive">
									{form.formState.errors.country.message}
								</p>
							)}
						</div>
						<fieldset
							className="min-w-0 space-y-3"
							aria-describedby={
								form.formState.errors.trainingType
									? 'training-type-error'
									: undefined
							}
						>
							<legend className="font-medium">What do you need?</legend>
							{[
								{ value: 'live', label: 'Live training for my team' },
								{ value: 'self-paced', label: 'Self-paced seats for my team' },
							].map(({ value, label }) => (
								<Label key={value} className="flex items-center gap-3">
									<input
										{...form.register('trainingType')}
										type="radio"
										value={value}
										required
										aria-invalid={!!form.formState.errors.trainingType}
									/>
									{label}
								</Label>
							))}
							{form.formState.errors.trainingType && (
								<p
									id="training-type-error"
									role="alert"
									className="text-destructive"
								>
									{form.formState.errors.trainingType.message}
								</p>
							)}
						</fieldset>
					</>
				)}

				{isCrashCourseTeamInvoice && (
					<div className="space-y-2">
						<Label htmlFor="invoiceSeatCount">Seats (at least 2)</Label>
						<Input
							{...form.register('invoiceSeatCount', {
								setValueAs: (value) =>
									value === '' ? undefined : Number(value),
							})}
							id="invoiceSeatCount"
							type="number"
							min={MIN_TEAM_INVOICE_SEATS}
							max={MAX_TEAM_INVOICE_SEATS}
							step={1}
							required
							aria-invalid={!!form.formState.errors.invoiceSeatCount}
							aria-describedby={
								form.formState.errors.invoiceSeatCount
									? 'invoice-seat-count-error'
									: undefined
							}
						/>
						{form.formState.errors.invoiceSeatCount && (
							<p
								id="invoice-seat-count-error"
								role="alert"
								className="text-destructive"
							>
								{form.formState.errors.invoiceSeatCount.message}
							</p>
						)}
					</div>
				)}

				<div className="space-y-2">
					<Label htmlFor="message">Message (Optional)</Label>
					<Textarea
						{...form.register('message')}
						id="message"
						placeholder="Tell us about your team and what you're looking to achieve..."
						className="min-h-[100px]"
					/>
				</div>

				{/* The house gold CTA, same object as the workshop buy button. */}
				<Button
					type="submit"
					size="lg"
					disabled={form.formState.isSubmitting}
					className={cn(WORKSHOP_CTA_BUTTON, 'w-full')}
				>
					{form.formState.isSubmitting ? (
						<>
							<Spinner className="w-4" aria-hidden="true" /> Sending...
						</>
					) : isCrashCourseTeamInvoice ? (
						'Request team invoice'
					) : source === 'training-partners' ? (
						'Send inquiry'
					) : (
						'Get team pricing'
					)}
				</Button>

				{isSubmitted && (
					<SuccessMessage message="Thanks for your interest! We'll be in touch soon." />
				)}
				{error && <ErrorMessage>{error}</ErrorMessage>}
			</form>
		</Form>
	)
}
