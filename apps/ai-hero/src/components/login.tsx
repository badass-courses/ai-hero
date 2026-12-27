'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import { Icon } from '@/components/brand/icons'
import { HeroShader } from '@/components/landing/hero-shader'
import { env } from '@/env.mjs'
import { useLoginCsrfToken } from '@/hooks/use-login-csrf-token'
import { authErrorView } from '@/lib/auth-error-view'
import { oauthAddressProblemMessage } from '@/lib/oauth-address-problem'
import {
	INVALID_LOGIN_EMAIL_MESSAGE,
	isOurAddress,
	isPlausibleLoginEmail,
	OUR_ADDRESS_MESSAGE,
} from '@/lib/login-email'
import { Provider } from '@/server/auth'
import { MailIcon } from 'lucide-react'
import { signIn } from 'next-auth/react'
import { useForm } from 'react-hook-form'
import toast from 'react-hot-toast'
import Balancer from 'react-wrap-balancer'

import { Button, Input, Label } from '@coursebuilder/ui'

/** Keep auth send failures on the form; success uses Auth.js's original URL. */
export async function requestEmailLogin(
	provider: string,
	email: string,
	callbackUrl: string,
	navigate: (url: string) => void = (url) => window.location.assign(url),
): Promise<string | undefined> {
	try {
		const result = await signIn(provider, {
			email: email.trim(),
			callbackUrl,
			redirect: false,
		})
		if (result?.error === 'CredentialsSignin') {
			if (result.code === 'EmailInactive' || result.code === 'SignInLimited')
				return authErrorView(result.code).message
			const [code, domain, extra] = result.code?.split(':') ?? []
			if (code === 'EmailRejected') {
				const message =
					"We can't send a sign-in link to that address. Please use a different email."
				return domain &&
					!extra &&
					/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)
					? `${message} Did you mean ${email.trim().toLowerCase().split('@')[0]}@${domain}?`
					: message
			}
		}
		if (result?.error === 'OurAddress') return OUR_ADDRESS_MESSAGE
		if (result?.ok && !result.error && result.url) {
			navigate(result.url)
			return
		}
	} catch {
		// The form must not go blank when the auth request itself fails.
	}
	return authErrorView(undefined).message
}

function OAuthLabel({ name, busy }: { name: string; busy: boolean }) {
	// Reserve the full label's space even when it wraps on narrow screens.
	return (
		<span className="grid items-center">
			<span className={`col-start-1 row-start-1 ${busy ? 'invisible' : ''}`}>
				Sign in with existing {name} account
			</span>
			{busy && <span className="col-start-1 row-start-1">Opening {name}…</span>}
		</span>
	)
}

export type LoginTemplateProps = {
	providers: Record<string, Provider> | null
	previewCsrf?: { initialToken: string | undefined }
	image?: React.ReactElement
	title?: string
	subtitle?: string
	callbackUrl?: string
	className?: string
}

export const Login: React.FC<React.PropsWithChildren<LoginTemplateProps>> = ({
	providers = {},
	previewCsrf,
	image,
	title,
	subtitle,
	callbackUrl: callbackUrlProp,
	className,
}) => {
	const {
		register,
		handleSubmit,
		formState: { isSubmitting, errors },
		setError,
	} = useForm<{ email: string }>()

	const searchParams = useSearchParams()

	const callbackUrl = callbackUrlProp
		? callbackUrlProp
		: searchParams.get('callbackUrl')
			? (searchParams.get('callbackUrl') as string)
			: '/'

	const message = searchParams.get('message')
		? (searchParams.get('message') as string)
		: null
	const error = searchParams.get('error')
		? (searchParams.get('error') as string)
		: null

	const addressProblem = oauthAddressProblemMessage(
		error,
		searchParams.get('provider'),
	)

	React.useEffect(() => {
		if (message) {
			toast.error(message as string, {
				icon: '⛔️',
			})
		}
		if (error) {
			switch (error) {
				case 'OAuthAccountNotLinked':
					toast.error(
						'That GitHub or Discord account is not linked to AI Hero. Sign in with email instead.',
						{
							icon: '⛔️',
							duration: 8000,
						},
					)
					break
				case 'OAuthCallback':
					toast.error('Sign-in was interrupted. Please try again.', {
						icon: '⛔️',
					})
					break
			}
		}
	}, [message, error])

	const [opening, setOpening] = React.useState<string | null>(null)
	const pending = React.useRef<number | null>(null)

	const resetOAuth = React.useCallback(() => {
		if (pending.current === null) return
		window.clearTimeout(pending.current)
		pending.current = null
		setOpening(null)
	}, [])

	React.useEffect(() => {
		function onPageShow(event: PageTransitionEvent) {
			if (event.persisted) resetOAuth()
		}
		window.addEventListener('pageshow', onPageShow)
		return () => {
			window.removeEventListener('pageshow', onPageShow)
			if (pending.current !== null) window.clearTimeout(pending.current)
			pending.current = null
		}
	}, [resetOAuth])

	async function startOAuth(provider: Provider) {
		if (pending.current !== null) return
		const attempt = window.setTimeout(resetOAuth, 10_000)
		pending.current = attempt
		setOpening(provider.id)
		try {
			// Own navigation so a late response cannot redirect a newer attempt.
			const result = await signIn(provider.id, {
				callbackUrl,
				redirect: false,
			})
			if (pending.current !== attempt) return
			if (result?.ok && !result.error && result.url) {
				window.location.assign(result.url)
				return
			}
		} catch {
			if (pending.current !== attempt) return
		}
		resetOAuth()
		toast.error('Sign-in was interrupted. Please try again.')
	}

	const githubProvider = providers?.github
	const discordProvider = providers?.discord
	const emailProvider = providers?.postmark
	const csrf = useLoginCsrfToken(
		previewCsrf?.initialToken,
		Boolean(previewCsrf && emailProvider),
	)
	const submitEmailSignIn = handleSubmit(async ({ email }) => {
		if (!emailProvider) return
		if (isOurAddress(email)) {
			setError('email', { type: 'validate', message: OUR_ADDRESS_MESSAGE })
			return
		}
		if (!isPlausibleLoginEmail(email)) {
			setError('email', {
				type: 'validate',
				message: INVALID_LOGIN_EMAIL_MESSAGE,
			})
			return
		}

		// Do not race a cookie set by the hydration GET. Auth.js fetches a
		// matching pair again on submit, even if hydration did not get one.
		if (csrf.pending.current) await csrf.pending.current
		const message = await requestEmailLogin(
			emailProvider.id,
			email,
			callbackUrl,
		)
		if (message) setError('email', { type: 'server', message })
	})

	return (
		<main data-login-template="" className={className}>
			<div aria-hidden data-login-background="">
				<HeroShader
					speed={0.2}
					frequency={7.0}
					displacement={0.018}
					displacementFreq={4.5}
					mouseFollow={0.03}
					mouseInfluence={0.55}
					flowY={0.2}
					flowX={0.2}
					intensity={1.0}
					saturation={1.25}
					sharpness={0.7}
					grain={0.1}
					grainTexture={0.3}
					grainScale={0.5}
					chromaOffset={13.0}
					vignette={0}
					mouseHalo={0.15}
					posterize={0.1}
					colorDrift={0.05}
					seed={10}
				/>
				{/* <div data-login-background-fade="" /> */}
			</div>
			<div data-login-card="">
				{image ? image : null}
				<h1 data-title="">
					{title ? title : `Log in`}
					{subtitle && <span data-subtitle="">{subtitle}</span>}
				</h1>
				{error === 'Verification' ? (
					<p data-verification-error="">
						<Balancer>
							That sign in link is no longer valid. It may have been used
							already or it may have expired. Please request a new log in link
							below.{' '}
							<a
								className="text-primary underline"
								href={`mailto:${env.NEXT_PUBLIC_SUPPORT_EMAIL}`}
							>
								Click here to email us
							</a>{' '}
							if you need help.
						</Balancer>
					</p>
				) : null}

				{error === 'TooManyLinks' ? (
					<p data-verification-error="">
						<Balancer>
							Too many sign-in links didn’t work just now. Wait 10 minutes, then
							ask for a new link below.
						</Balancer>
					</p>
				) : null}

				{addressProblem ? (
					<p data-verification-error="">
						<Balancer>{addressProblem}</Balancer>
					</p>
				) : null}

				<div data-providers-container="">
					{discordProvider ? (
						<Button
							data-button=""
							variant="outline"
							className="h-auto min-h-10 w-full whitespace-normal py-2 text-balance"
							disabled={opening !== null}
							aria-busy={opening === discordProvider.id}
							onClick={() => startOAuth(discordProvider)}
						>
							<Icon
								className="mr-2 flex shrink-0 items-center justify-center"
								name="Discord"
								size="20"
							/>
							<OAuthLabel
								name={discordProvider.name}
								busy={opening === discordProvider.id}
							/>
						</Button>
					) : null}
					{githubProvider ? (
						<Button
							data-button=""
							variant="outline"
							className="h-auto min-h-10 w-full whitespace-normal py-2 text-balance"
							disabled={opening !== null}
							aria-busy={opening === githubProvider.id}
							onClick={() => startOAuth(githubProvider)}
						>
							<svg
								width={20}
								height={20}
								viewBox={'0 0 16 16'}
								role={'img'}
								className="mr-2 flex shrink-0 items-center justify-center"
								xmlns="http://www.w3.org/2000/svg"
							>
								<title>{'Github'}</title>
								<path
									fillRule="evenodd"
									clipRule="evenodd"
									fill="currentColor"
									d="M8,0.2c-4.4,0-8,3.6-8,8c0,3.5,2.3,6.5,5.5,7.6 C5.9,15.9,6,15.6,6,15.4c0-0.2,0-0.7,0-1.4C3.8,14.5,3.3,13,3.3,13c-0.4-0.9-0.9-1.2-0.9-1.2c-0.7-0.5,0.1-0.5,0.1-0.5 c0.8,0.1,1.2,0.8,1.2,0.8C4.4,13.4,5.6,13,6,12.8c0.1-0.5,0.3-0.9,0.5-1.1c-1.8-0.2-3.6-0.9-3.6-4c0-0.9,0.3-1.6,0.8-2.1 c-0.1-0.2-0.4-1,0.1-2.1c0,0,0.7-0.2,2.2,0.8c0.6-0.2,1.3-0.3,2-0.3c0.7,0,1.4,0.1,2,0.3c1.5-1,2.2-0.8,2.2-0.8 c0.4,1.1,0.2,1.9,0.1,2.1c0.5,0.6,0.8,1.3,0.8,2.1c0,3.1-1.9,3.7-3.7,3.9C9.7,12,10,12.5,10,13.2c0,1.1,0,1.9,0,2.2 c0,0.2,0.1,0.5,0.6,0.4c3.2-1.1,5.5-4.1,5.5-7.6C16,3.8,12.4,0.2,8,0.2z"
								/>
							</svg>
							<OAuthLabel
								name={githubProvider.name}
								busy={opening === githubProvider.id}
							/>
						</Button>
					) : null}
				</div>
				{(githubProvider || discordProvider) && (
					<div data-separator="">
						<div className="bg-border absolute left-1/2 h-px w-full -translate-x-1/2" />
						<span className="bg-background text-muted-foreground relative z-10 px-4 text-sm">
							or
						</span>
					</div>
				)}
				{emailProvider ? (
					<form
						data-form=""
						method="post"
						action={csrf.token ? emailProvider.signinUrl : undefined}
						onSubmit={submitEmailSignIn}
					>
						{csrf.token && (
							<>
								<input type="hidden" name="csrfToken" value={csrf.token} />
								<input type="hidden" name="callbackUrl" value={callbackUrl} />
							</>
						)}
						<Label data-label="" htmlFor="email">
							Email address
						</Label>
						<div data-input-container="">
							<div data-icon="">
								{/* <svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 20 20"
									fill="currentColor"
									aria-hidden="true"
								>
									<path d="M2.003 5.884L10 9.882l7.997-3.998A2 2 0 0016 4H4a2 2 0 00-1.997 1.884z" />
									<path d="M18 8.118l-8 4-8-4V14a2 2 0 002 2h12a2 2 0 002-2V8.118z" />
								</svg> */}
								<MailIcon
									strokeWidth={1.5}
									className="text-muted-foreground size-5"
								/>
							</div>
							<Input
								data-input=""
								id="email"
								type="email"
								required={true}
								aria-invalid={errors.email ? true : undefined}
								placeholder="you@example.com"
								{...register('email', { required: true })}
							/>
						</div>
						{errors.email ? (
							<p
								data-email-error=""
								role="alert"
								className="text-destructive text-sm"
							>
								{errors.email.message || INVALID_LOGIN_EMAIL_MESSAGE}
							</p>
						) : null}
						<Button
							type="submit"
							data-button=""
							disabled={isSubmitting}
							className="relative overflow-hidden"
						>
							<span>
								{isSubmitting ? 'Sending login link…' : 'Email me a login link'}
							</span>
							<div
								style={{
									backgroundSize: '200% 100%',
								}}
								className="animate-shine absolute inset-0 bg-[linear-gradient(120deg,rgba(255,255,255,0)40%,rgba(255,255,255,1)50%,rgba(255,255,255,0)60%)] opacity-10 dark:opacity-20"
							/>
						</Button>
					</form>
				) : null}
			</div>
		</main>
	)
}
