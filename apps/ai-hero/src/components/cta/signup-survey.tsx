'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { TYPE } from '@/components/landing/type'
import {
	SIGNUP_SURVEY_HEADER,
	SIGNUP_SURVEY_PATH,
	SURVEY_TEXT_LIMIT,
	signupSurveyRole,
	type SignupSurveyAnswer,
	type SignupSurveyEvent,
	type SignupSurveyStep,
} from '@/lib/signup-survey/contract'

import { SIGNUP_SURVEY_COPY as copy } from './signup-survey-copy'

async function fetchSignupSurvey(url: string, init: RequestInit) {
	if (typeof AbortSignal.timeout === 'function') {
		return fetch(url, { ...init, signal: AbortSignal.timeout(5000) })
	}
	const controller = new AbortController()
	const timeout = setTimeout(() => controller.abort(), 5000)
	try {
		return await fetch(url, { ...init, signal: controller.signal })
	} finally {
		clearTimeout(timeout)
	}
}

async function send(token: string, event: SignupSurveyEvent) {
	// Retry only an explicit not-ready receipt. Once the page is hidden or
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
		for (const wait of [0, 250, 750, 1500, 2500, 5000, 5000, 5000]) {
			if (wait) {
				if (left) break
				await new Promise((resolve) => setTimeout(resolve, wait))
				if (left) break
			}
			const response = await fetchSignupSurvey(SIGNUP_SURVEY_PATH, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					[SIGNUP_SURVEY_HEADER]: token,
				},
				body: JSON.stringify(event),
				keepalive: true,
			})
			if (response.ok) return
			if (response.status !== 425) break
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
}: {
	token: string
	confirmation: string
}) {
	const [step, setStep] = useState<SignupSurveyStep | 'done' | 'dismissed'>(1)
	const [other, setOther] = useState(false)
	const [text, setText] = useState('')
	const [status, setStatus] = useState<'idle' | 'saving' | 'failed'>('idle')
	const saving = useRef(false)
	const shown = useRef(new Set<SignupSurveyStep>())
	const heading = useRef<HTMLHeadingElement>(null)
	const writeIn = useRef<HTMLTextAreaElement>(null)
	const id = useId()

	useEffect(() => {
		if (step === 'done' || step === 'dismissed' || shown.current.has(step))
			return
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
		if (saving.current) return
		saving.current = true
		setStatus('saving')
		try {
			await send(token, event)
			advance(event.step)
		} catch {
			setStatus('failed')
		} finally {
			saving.current = false
		}
	}

	function skip(all: boolean) {
		if (saving.current || step === 'done' || step === 'dismissed') return
		void send(token, { action: all ? 'dismissed' : 'skipped', step }).catch(
			() => undefined,
		)
		advance(all ? 'dismissed' : step)
	}

	return (
		<div className="not-prose w-full space-y-4 text-left">
			<p
				className={`${TYPE.metaProse} font-semibold text-foreground`}
				role="status"
			>
				{confirmation}
			</p>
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
									disabled={status === 'saving'}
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
								disabled={status === 'saving'}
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
								readOnly={status === 'saving'}
								className={`${control} w-full border border-input bg-background py-3 text-foreground`}
							/>
							<button
								type="submit"
								disabled={!text.trim() || status === 'saving'}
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
					{status === 'failed' && (
						<p role="alert" className={`${TYPE.meta} text-destructive`}>
							{copy.saveFailed}
						</p>
					)}
					<div className="flex flex-wrap gap-2">
						<button
							type="button"
							className={quiet}
							disabled={status === 'saving'}
							onClick={() => skip(false)}
						>
							{copy.skip}
						</button>
						<button
							type="button"
							className={quiet}
							disabled={status === 'saving'}
							onClick={() => skip(true)}
						>
							{copy.skipAll}
						</button>
					</div>
				</section>
			)}
		</div>
	)
}
