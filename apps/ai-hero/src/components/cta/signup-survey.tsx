'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { TYPE } from '@/components/landing/type'
import {
	SIGNUP_SURVEY_HEADER,
	SIGNUP_SURVEY_PATH,
	SIGNUP_SURVEY_STEP_LEASE_SECONDS,
	SURVEY_TEXT_LIMIT,
	signupSurveyRole,
	type SignupSurveyAnswer,
	type SignupSurveyEvent,
	type SignupSurveyStep,
} from '@/lib/signup-survey/contract'

import { SIGNUP_SURVEY_COPY as copy } from './signup-survey-copy'

async function fetchSignupSurvey(url: string, init: RequestInit) {
	const controller = new AbortController()
	const abort = () => controller.abort()
	if (init.signal?.aborted) abort()
	init.signal?.addEventListener('abort', abort, { once: true })
	const timeout = setTimeout(abort, 5000)
	try {
		return await fetch(url, { ...init, signal: controller.signal })
	} finally {
		clearTimeout(timeout)
		init.signal?.removeEventListener('abort', abort)
	}
}

function retryAfterMs(header: string | null) {
	if (header === null) return 1000
	if (/^\d+$/.test(header)) return Number(header) * 1000
	const at = Date.parse(header)
	return Number.isFinite(at) ? Math.max(0, at - Date.now()) : 1000
}

async function send(
	token: string,
	event: SignupSurveyEvent,
	signal?: AbortSignal,
): Promise<'saved' | 'abandoned' | 'expired' | 'closed'> {
	// Retry an explicit not-ready receipt or retry-once service response. Once the page is hidden or
	// leaving, never replay the answer in the background.
	let left = document.visibilityState === 'hidden'
	const pageHide = () => {
		left = true
	}
	const visibilityChange = () => {
		if (document.visibilityState === 'hidden') left = true
	}
	window.addEventListener('pagehide', pageHide)
	document.addEventListener('visibilitychange', visibilityChange)
	try {
		const waits = [250, 750, 1500, 2500, 5000, 5000, 5000]
		let retried503 = false
		let wait = 0
		for (;;) {
			if (left || signal?.aborted) return 'abandoned'
			if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
			if (left || signal?.aborted) return 'abandoned'
			const response = await fetchSignupSurvey(SIGNUP_SURVEY_PATH, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					[SIGNUP_SURVEY_HEADER]: token,
				},
				body: JSON.stringify(event),
				keepalive: event.action !== 'answered',
				signal,
			})
			if (response.ok) return 'saved'
			if (event.action === 'shown' || event.action === 'dismissed') break
			if (response.status === 401) return 'expired'
			if (response.status === 404 || response.status === 410) return 'closed'
			if (response.status === 503) {
				if (retried503) break
				retried503 = true
				wait = retryAfterMs(response.headers.get('Retry-After'))
				// A skip has no reader text and can retry after the pending answer lease.
				const maxWait =
					event.action === 'skipped'
						? SIGNUP_SURVEY_STEP_LEASE_SECONDS * 1000
						: 5000
				if (wait > maxWait || left) break
				continue
			}
			const next = waits.shift()
			if (response.status !== 425 || next === undefined) break
			wait = next
		}
		throw new Error('signup-survey-request-failed')
	} finally {
		window.removeEventListener('pagehide', pageHide)
		document.removeEventListener('visibilitychange', visibilityChange)
	}
}

const control = `min-h-11 rounded-[9px] px-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${TYPE.meta}`
const choice = `${control} w-full border border-input bg-background text-left text-foreground hover:bg-muted disabled:opacity-60`
const quiet = `${control} text-muted-foreground underline underline-offset-4 hover:text-foreground disabled:opacity-60`
const nextStep = { 1: 2, 2: 3, 3: 'done' } as const

// A step advances after a confirmed save or an explicit skip. A failed save
// stays on that step; the signup confirmation sits outside the step state.
export function SignupSurvey({
	token,
	confirmation,
	confirmationRequired = true,
}: {
	token: string
	confirmation: string
	confirmationRequired?: boolean
}) {
	const [step, setStep] = useState<SignupSurveyStep | 'done' | 'dismissed'>(1)
	const [other, setOther] = useState(false)
	const [text, setText] = useState('')
	const [status, setStatus] = useState<
		'idle' | 'saving' | 'failed' | 'expired'
	>('idle')
	const answerDisabled = status === 'saving' || status === 'expired'
	const saving = useRef<AbortController | null>(null)
	const shown = useRef(new Set<SignupSurveyStep>())
	const heading = useRef<HTMLHeadingElement>(null)
	const confirmationRef = useRef<HTMLParagraphElement>(null)
	const writeIn = useRef<HTMLTextAreaElement>(null)
	const id = useId()

	useEffect(() => {
		if (step === 'done' || step === 'dismissed') {
			confirmationRef.current?.focus()
			return
		}
		if (shown.current.has(step)) return
		shown.current.add(step)
		heading.current?.focus()
		void send(token, { action: 'shown', step }).catch(() => undefined)
	}, [step, token])

	useEffect(() => {
		if (other) writeIn.current?.focus()
	}, [other])

	function advance(from: SignupSurveyStep | 'dismissed') {
		setText('')
		setOther(false)
		setStatus('idle')
		setStep(from === 'dismissed' ? from : nextStep[from])
	}

	async function answer(event: SignupSurveyAnswer) {
		if (saving.current || status === 'expired') return
		const pending = new AbortController()
		saving.current = pending
		setStatus('saving')
		try {
			const result = await send(token, event, pending.signal)
			if (pending.signal.aborted) return
			if (result === 'expired') setStatus('expired')
			else if (result === 'abandoned') setStatus('idle')
			else advance(result === 'closed' ? 'dismissed' : event.step)
		} catch {
			if (!pending.signal.aborted) setStatus('failed')
		} finally {
			if (saving.current === pending) saving.current = null
		}
	}

	function skip(all: boolean) {
		if (step === 'done' || step === 'dismissed') return
		saving.current?.abort()
		saving.current = null
		if (status !== 'expired')
			void send(token, { action: all ? 'dismissed' : 'skipped', step }).catch(
				() => undefined,
			)
		advance(all || status === 'expired' ? 'dismissed' : step)
	}

	return (
		<div className="not-prose w-full space-y-4 text-left">
			<p
				className={`${TYPE.metaProse} font-semibold text-foreground`}
				id={`${id}-confirmation`}
				ref={confirmationRef}
				tabIndex={-1}
			>
				{confirmation}
			</p>
			{confirmationRequired && (
				<p className={`${TYPE.metaProse} text-muted-foreground`}>
					{copy.inboxHelp}
				</p>
			)}
			{step === 'done' && (
				<p className={TYPE.metaProse} role="status">
					{copy.thanks}
				</p>
			)}
			{step !== 'done' && step !== 'dismissed' && (
				<section
					aria-labelledby={id}
					className="space-y-3 border-t border-border pt-4"
				>
					<p className={`${TYPE.command} text-muted-foreground`}>
						{copy.progress[step]}
					</p>
					<h3
						id={id}
						ref={heading}
						aria-describedby={step === 1 ? `${id}-confirmation` : undefined}
						tabIndex={-1}
						className={`${TYPE.panelTitle} text-foreground`}
					>
						{copy.questions[step]}
					</h3>
					{step === 1 && (
						<div className="grid gap-2">
							{signupSurveyRole.options.map((role) => (
								<button
									key={role}
									type="button"
									className={choice}
									disabled={answerDisabled}
									onClick={() =>
										void answer({ action: 'answered', step, role })
									}
								>
									{copy.roles[role]}
								</button>
							))}
							<button
								type="button"
								aria-expanded={other}
								aria-controls={`${id}-input`}
								className={choice}
								disabled={answerDisabled}
								onClick={() => setOther(!other)}
							>
								{copy.other}
							</button>
						</div>
					)}
					{(step !== 1 || other) && (
						<form
							className="grid gap-2"
							onSubmit={(event) => {
								event.preventDefault()
								const value = text.trim()
								if (!value) return
								void answer(
									step === 1
										? { action: 'answered', step, role: 'other', text: value }
										: { action: 'answered', step, text: value },
								)
							}}
						>
							{step === 1 && (
								<label htmlFor={`${id}-input`} className={TYPE.meta}>
									{copy.otherPrompt}
								</label>
							)}
							{step === 3 && (
								<p
									id={`${id}-optional`}
									className={`${TYPE.meta} text-muted-foreground`}
								>
									{copy.optional}
								</p>
							)}
							<textarea
								id={`${id}-input`}
								ref={writeIn}
								aria-labelledby={step === 1 ? undefined : id}
								aria-describedby={step === 3 ? `${id}-optional` : undefined}
								value={text}
								onChange={(event) => setText(event.target.value)}
								maxLength={SURVEY_TEXT_LIMIT}
								rows={3}
								readOnly={answerDisabled}
								className={`${control} w-full border border-input bg-background py-3 text-foreground`}
							/>
							<button
								type="submit"
								disabled={!text.trim() || answerDisabled}
								className={`${control} w-fit bg-accent-fill font-bold text-accent-fill-foreground hover:bg-accent-fill-hover disabled:opacity-60`}
							>
								{step === 3 ? copy.finish : copy.next}
							</button>
						</form>
					)}
					{status === 'saving' && (
						<p role="status" className={TYPE.meta}>
							{copy.saving}
						</p>
					)}
					{(status === 'failed' || status === 'expired') && (
						<p role="alert" className={`${TYPE.meta} text-destructive`}>
							{status === 'expired' ? copy.expired : copy.saveFailed}
						</p>
					)}
					<div className="flex flex-wrap gap-2">
						{status !== 'expired' && (
							<button
								type="button"
								className={quiet}
								onClick={() => skip(false)}
							>
								{copy.skip}
							</button>
						)}
						<button type="button" className={quiet} onClick={() => skip(true)}>
							{copy.skipAll}
						</button>
					</div>
				</section>
			)}
		</div>
	)
}
