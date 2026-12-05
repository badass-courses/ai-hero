import React from 'react'
import { SignupSurvey } from '@/components/cta/signup-survey'
import Spinner from '@/components/spinner'
import { useConvertkitForm } from '@/hooks/use-convertkit-form'
import { NEWSLETTER_CONFIRMATION_COPY } from '@/components/cta/signup-confirmation-copy'
import { SIGNUP_SURVEY_COPY } from '@/components/cta/signup-survey-copy'
import { type Subscriber } from '@/schemas/subscriber'
import { CK_SUBSCRIBER_KEY } from '@skillrecordings/config'
import queryString from 'query-string'
import * as Yup from 'yup'

import { Button, Input, Label } from '@coursebuilder/ui'

export type SubscribeFormProps = {
	actionLabel?: string
	successMessage?: string | React.ReactElement
	errorMessage?: string | React.ReactElement
	submitButtonElem?: React.ReactElement<{
		type?: 'submit'
		disabled?: boolean
		children?: React.ReactNode
	}>
	onError?: (error?: any) => void
	onSuccess?: (
		subscriber?: Subscriber,
		email?: string,
		inlineSurvey?: true,
	) => void | Promise<void>
	inlineSurvey?: boolean
	surveyPlacement?: import('@/lib/signup-survey/contract').SignupSurveyPlacement
	formId?: number
	subscribeApiURL?: string
	id?: string
	fields?: Record<string, string>
	className?: string
	validationSchema?: Yup.ObjectSchema<any>
	validateOnChange?: boolean
	[rest: string]: any
}

/**
 * This form posts to a designated api URL (assumes `/api/convertkit/subscribe
 * by default`)
 *
 * Styling is handled by css! In the following example we utilize Tailwind and `@apply`
 *
 * @example
 * ```css
 * [data-sr-convertkit-subscribe-form] {
 *     @apply flex flex-col w-full max-w-[340px] mx-auto;
 *     [data-sr-input] {
 *         @apply block mb-4 w-full px-4 py-3 border placeholder-opacity-60 bg-opacity-50 rounded-lg shadow sm:text-base sm:leading-6;
 *     }
 *     [data-sr-input-label] {
 *         @apply font-medium pb-1 inline-block;
 *     }
 *     [data-sr-input-asterisk] {
 *         @apply opacity-50;
 *     }
 *     [data-sr-button] {
 *         @apply pt-4 pb-5 mt-4 flex items-center justify-center rounded-lg text-black bg-yellow-500 hover:bg-opacity-100 transition font-bold text-lg focus-visible:ring-yellow-200 hover:scale-105 hover:-rotate-1 hover:bg-yellow-400;
 *     }
 * }
 *```
 * @param formId the Convertkit form id, defaults to `process.env.NEXT_PUBLIC_CONVERTKIT_SIGNUP_FORM`
 * @param submitButtonElem an element to use as the button for the form submit
 * @param errorMessage A string or element representing the message shown on error
 * @param successMessage A string or element representing the message shown on success
 * @param actionLabel Label for the button (not used if submitButtonElem is used)
 * @param onError function to call on error
 * @param onSuccess function to call on success
 * @param subscribeApiURL optional param to override the api url that gets posted to
 * @param id
 * @param fields custom subscriber fields to create or update
 * @param className
 * @param validationSchema
 * @param validateOnChange
 * @param rest anything else!
 * @constructor
 */
export const SubscribeToConvertkitForm: React.FC<
	React.PropsWithChildren<SubscribeFormProps>
> = ({
	formId,
	submitButtonElem,
	errorMessage = <p>Something went wrong.</p>,
	successMessage = <p>Thanks!</p>,
	actionLabel = 'Subscribe',
	onError = () => {},
	onSuccess = () => {},
	subscribeApiURL,
	id,
	fields,
	className,
	validationSchema,
	validateOnChange,
	inlineSurvey,
	surveyPlacement,
	...rest
}) => {
	const {
		isSubmitting,
		status,
		handleChange,
		handleSubmit,
		errors,
		touched,
		surveyToken,
		surveyConfirmationRequired,
	} = useConvertkitForm({
		formId,
		onSuccess,
		onError,
		fields,
		submitUrl: subscribeApiURL,
		validationSchema,
		validateOnChange,
		requestSurvey: inlineSurvey === true,
		surveyPlacement,
	})

	if (status === 'success' && surveyToken)
		return (
			<SignupSurvey
				token={surveyToken}
				confirmation={
					surveyConfirmationRequired
						? NEWSLETTER_CONFIRMATION_COPY
						: SIGNUP_SURVEY_COPY.joined
				}
				confirmationRequired={surveyConfirmationRequired}
			/>
		)

	return (
		<form
			data-sr-convertkit-subscribe-form={status}
			onSubmit={handleSubmit}
			className={className}
			{...rest}
		>
			<div data-sr-fieldset="" className="w-full">
				<Label
					data-sr-input-label=""
					htmlFor={id ? `first_name_${id}` : 'first_name'}
				>
					First Name
				</Label>
				<Input
					data-input-with-error={Boolean(
						touched.first_name && errors.first_name,
					)}
					// 48px below 900px, 44px above. Mobile fields are the spec's one
					// deliberate size increase (Mobile Patterns § 3d): 44px is a fine
					// pointer target and a poor thumb target, and this form is the
					// site's main conversion surface.
					className="h-12 rounded-[9px] desk:h-11"
					name="first_name"
					id={id ? `first_name_${id}` : 'first_name'}
					onChange={handleChange}
					placeholder="Name"
					type="text"
				/>
				{validationSchema && touched.first_name && errors.first_name && (
					<p data-input-error-message>{errors.first_name}</p>
				)}
			</div>
			<div data-sr-fieldset="" className="w-full">
				<Label data-sr-input-label="" htmlFor={id ? `email_${id}` : 'email'}>
					Email*
				</Label>
				<Input
					data-input-with-error={Boolean(touched.email && errors.email)}
					// 48px below 900px, 44px above. Mobile fields are the spec's one
					// deliberate size increase (Mobile Patterns § 3d): 44px is a fine
					// pointer target and a poor thumb target, and this form is the
					// site's main conversion surface.
					className="h-12 rounded-[9px] desk:h-11"
					name="email"
					id={id ? `email_${id}` : 'email'}
					onChange={handleChange}
					placeholder="you@example.com"
					type="email"
					required
				/>
				{validationSchema && touched.email && errors.email && (
					<p data-input-error-message>{errors.email}</p>
				)}
			</div>
			{submitButtonElem ? (
				React.cloneElement(submitButtonElem, {
					type: 'submit',
					disabled: Boolean(isSubmitting),
					children: isSubmitting ? (
						<Spinner className="h-5 w-5" />
					) : (
						submitButtonElem.props.children
					),
				})
			) : (
				<Button
					variant="default"
					size="lg"
					disabled={
						(touched.first_name && errors.first_name) ||
						(touched.email && errors.email) ||
						Boolean(isSubmitting)
					}
					type="submit"
					formNoValidate={Boolean(validationSchema)}
					// House defaults, not `rounded-none`: this is the shared Kit form,
					// so a caller that does not restyle it (the cohort pricing widget,
					// for one) should still come out looking like the rest of the site.
					// Callers that DO restyle still win — they target these through the
					// form (`[&_input]:…`), which outscores a class on the element.
					// 50px on mobile, a notch above the 48px fields so the submit still
					// reads as the heaviest thing in the stack once everything is full
					// width and the row order is the only hierarchy left.
					className="bg-accent-fill text-accent-fill-foreground hover:bg-accent-fill-hover relative h-[50px] cursor-pointer rounded-[9px] px-5 text-[15px] font-bold desk:h-11"
				>
					{isSubmitting ? <Spinner className="h-5 w-5" /> : actionLabel}
					<div
						style={{
							backgroundSize: '200% 100%',
						}}
						// rounded-[inherit]: the shine overlays the button edge to edge, so
						// it has to take whatever radius the button was given (squared
						// here, pill on the skills CTA) or it spills past rounded corners.
						className="animate-shine absolute inset-0 overflow-hidden rounded-[inherit] bg-[linear-gradient(120deg,rgba(255,255,255,0)40%,rgba(255,255,255,1)50%,rgba(255,255,255,0)60%)] opacity-10 dark:opacity-20"
					/>
				</Button>
			)}
			{status === 'success' &&
				(React.isValidElement(successMessage) ? (
					successMessage
				) : (
					<p>{successMessage}</p>
				))}
			{status === 'error' &&
				(React.isValidElement(errorMessage) ? (
					errorMessage
				) : (
					<p>{errorMessage}</p>
				))}
		</form>
	)
}

export default SubscribeToConvertkitForm

export const redirectUrlBuilder = (
	subscriber: Subscriber,
	path: string,
	queryParams?: {
		[key: string]: string
	},
) => {
	const url = queryString.stringifyUrl({
		url: path,
		query: {
			[CK_SUBSCRIBER_KEY]: subscriber.id,
			email: subscriber.email_address,
			...queryParams,
		},
	})
	return url
}
