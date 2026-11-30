import {
	SIGNUP_SURVEY_HEADER,
	SIGNUP_SURVEY_PLACEMENT_HEADER,
	type SignupSurveyPlacement,
} from '@/lib/signup-survey/contract'
import { type Subscriber } from '@/schemas/subscriber'
import axios from 'axios'
import { useFormik } from 'formik'
import * as Yup from 'yup'

import { useSubscribeBotProtection } from './use-subscribe-bot-protection'

export function useConvertkitForm({
	submitUrl = `/api/coursebuilder/subscribe-to-list/convertkit`,
	formId = 0,
	fields,
	onSuccess,
	onError,
	validationSchema,
	validateOnChange = false,
	requestSurvey = false,
	surveyPlacement,
}: {
	submitUrl?: string
	formId?: number
	onSuccess: (
		subscriber: Subscriber,
		email?: string,
		inlineSurvey?: true,
	) => void | Promise<void>
	onError: (error?: any) => void
	fields?: any
	validationSchema?: Yup.ObjectSchema<any>
	validateOnChange?: boolean
	requestSurvey?: boolean
	surveyPlacement?: SignupSurveyPlacement
}): {
	surveyToken?: string
	surveyConfirmationRequired: boolean
	isSubmitting: boolean
	status: string
	handleChange: any
	handleSubmit: any
	errors: any
	touched: any
} {
	const prepareBotProtection = useSubscribeBotProtection(submitUrl)
	const { isSubmitting, status, handleChange, handleSubmit, errors, touched } =
		useFormik({
			initialStatus: '',
			initialValues: {
				email: '',
				first_name: '',
			},
			validationSchema:
				validationSchema ||
				Yup.object().shape({
					email: Yup.string()
						.email('Invalid email address')
						.required('Required'),
					first_name: Yup.string(),
				}),
			validateOnChange: validateOnChange,
			enableReinitialize: true,
			onSubmit: async ({ email, first_name }, { setStatus }) => {
				try {
					await prepareBotProtection()
					const data = {
						email,
						name: first_name,
						...(formId > 0 ? { listId: formId } : {}),
						fields,
					}
					const response = requestSurvey
						? await axios.post(submitUrl, data, {
								headers: {
									[SIGNUP_SURVEY_HEADER]: '1',
									...(surveyPlacement && {
										[SIGNUP_SURVEY_PLACEMENT_HEADER]: surveyPlacement,
									}),
								},
							})
						: await axios.post(submitUrl, data)
					const subscriber: Subscriber = response.data
					const token: unknown = requestSurvey
						? response.headers?.[SIGNUP_SURVEY_HEADER]
						: undefined
					const surveyToken =
						subscriber && typeof token === 'string' && token ? token : undefined
					setStatus(
						surveyToken
							? {
									surveyToken,
									surveyConfirmationRequired:
										subscriber.state === 'awaiting-confirmation' ||
										subscriber.state === 'inactive',
								}
							: subscriber
								? 'success'
								: 'error',
					)
					try {
						if (surveyToken) await onSuccess(subscriber, email, true)
						else await onSuccess(subscriber, email)
					} catch (callbackError) {
						// Kit already accepted the request. Preserve the successful form
						// state even when navigation or analytics fails afterwards.
						onError(callbackError)
					}
				} catch (error) {
					onError(error)
					setStatus('error')
				}
			},
		})

	const surveyToken =
		typeof status?.surveyToken === 'string' ? status.surveyToken : undefined
	return {
		isSubmitting,
		status: surveyToken ? 'success' : status,
		handleChange,
		handleSubmit,
		errors,
		touched,
		surveyToken,
		surveyConfirmationRequired: status?.surveyConfirmationRequired === true,
	}
}
