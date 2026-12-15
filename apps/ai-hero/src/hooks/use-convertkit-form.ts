import axios from 'axios'
import { useFormik } from 'formik'
import * as Yup from 'yup'

import { useSubscribeBotProtection } from './use-subscribe-bot-protection'

type SubscribeReceipt = {
	ok: true
	state?: 'active' | 'awaiting-confirmation'
}

/** The form already knows the email; the route only supplies signup state. */
export type SubscribeFormResult = Pick<SubscribeReceipt, 'state'> & {
	email_address: string
}

export function useConvertkitForm({
	submitUrl = `/api/coursebuilder/subscribe-to-list/convertkit`,
	formId = 0,
	fields,
	onSuccess,
	onError,
	validationSchema,
	validateOnChange = false,
}: {
	submitUrl?: string
	formId?: number
	onSuccess: (subscriber: SubscribeFormResult, email: string) => void | Promise<void>
	onError: (error?: any) => void
	fields?: any
	validationSchema?: Yup.ObjectSchema<any>
	validateOnChange?: boolean
}): {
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
					const response = await axios.post<SubscribeReceipt>(submitUrl, {
						email,
						name: first_name,
						...(formId > 0 ? { listId: formId } : {}),
						fields,
					})
					if (response.data?.ok !== true) {
						throw new Error('Signup not acknowledged')
					}
					const result: SubscribeFormResult = {
						state: response.data.state,
						email_address: email.trim(),
					}
					setStatus('success')
					try {
						await onSuccess(result, email)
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

	return { isSubmitting, status, handleChange, handleSubmit, errors, touched }
}
