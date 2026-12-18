'use client'

import { useEffect, useState } from 'react'
import { TYPE } from '@/components/landing/type'

const endpoint = '/api/team-telemetry/token'
const button = `${TYPE.meta} border-input hover:bg-muted focus-visible:ring-ring min-h-11 rounded-[9px] border px-4 focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-60`

type Token = {
	id: string
	status: 'active' | 'expired' | 'revoked'
	expiresAt: string
}
type Minted = Pick<Token, 'id' | 'expiresAt'> & {
	token: string
	apiUrl: string
	mcpUrl: string
}

const STATUS_LABEL: Record<Token['status'], string> = {
	active: 'Active',
	expired: 'Expired',
	revoked: 'Revoked',
}

export function TeamTelemetryAccess() {
	const [open, setOpen] = useState(false)
	return (
		<details
			className="mt-6 max-w-2xl"
			onToggle={(event) => setOpen(event.currentTarget.open)}
		>
			<summary
				className={`${TYPE.cardTitle} focus-visible:ring-ring min-h-11 cursor-pointer py-3 focus-visible:ring-2`}
			>
				API and MCP access
			</summary>
			{open && <TokenPanel />}
		</details>
	)
}

function TokenPanel() {
	const [tokens, setTokens] = useState<Token[]>([])
	const [created, setCreated] = useState<Minted | null>(null)
	const [busy, setBusy] = useState(true)
	const [error, setError] = useState('')
	const [copied, setCopied] = useState(false)

	useEffect(() => {
		const controller = new AbortController()
		async function load() {
			try {
				const response = await fetch(endpoint, {
					signal: controller.signal,
					cache: 'no-store',
				})
				if (!response.ok) throw new Error()
				setTokens((await response.json()).tokens)
			} catch {
				if (!controller.signal.aborted)
					setError(
						'Could not load tokens. Close and reopen this section to retry.',
					)
			} finally {
				if (!controller.signal.aborted) setBusy(false)
			}
		}
		void load()
		return () => controller.abort()
	}, [])

	async function update(id?: string) {
		setBusy(true)
		setError('')
		try {
			const response = await fetch(
				endpoint,
				id
					? {
							method: 'DELETE',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({ id }),
						}
					: { method: 'POST' },
			)
			if (!response.ok) throw new Error()
			if (id) {
				if (created?.id === id) setCreated(null)
				setTokens((rows) =>
					rows.map((row) =>
						row.id === id ? { ...row, status: 'revoked' } : row,
					),
				)
			} else {
				const minted: Minted = await response.json()
				setCopied(false)
				setCreated(minted)
				setTokens((rows) => [
					{ id: minted.id, expiresAt: minted.expiresAt, status: 'active' },
					...rows,
				])
			}
		} catch {
			setError(
				'Could not confirm the change. Reopen this section to check your tokens.',
			)
		} finally {
			setBusy(false)
		}
	}

	async function copy(value: string) {
		try {
			await navigator.clipboard.writeText(value)
			setError('')
			setCopied(true)
		} catch {
			setError('Select the token and copy it manually.')
		}
	}

	return (
		<div className={`${TYPE.metaProse} flex flex-col items-start gap-4`}>
			<p>
				Read progress for every team you manage, including learner names and
				email addresses. Keep your token and exports private.
			</p>
			{created ? (
				<div className="bg-muted w-full space-y-3 rounded-lg p-4">
					<p role="status">
						Save this token now. You can’t see it again once you dismiss it.
					</p>
					<code className={`${TYPE.metaMono} block select-all break-all`}>
						{created.token}
					</code>
					<div className="flex flex-wrap gap-2">
						<button
							type="button"
							className={button}
							onClick={() => copy(created.token)}
						>
							{copied ? 'Copied' : 'Copy token'}
						</button>
						<button
							type="button"
							className={button}
							onClick={() => setCreated(null)}
						>
							I’ve saved it
						</button>
					</div>
					<p>
						Use a bearer token with{' '}
						<code className="break-all">{created.mcpUrl}</code> in your MCP
						client.
					</p>
					<p>
						Set <code className="break-all">AI_HERO_TEAM_TELEMETRY_TOKEN</code>{' '}
						in your environment, then fetch your teams over HTTP.
					</p>
					<pre className={`${TYPE.command} whitespace-pre-wrap break-all`}>
						<code>{`curl -H "Authorization: Bearer $AI_HERO_TEAM_TELEMETRY_TOKEN" ${created.apiUrl}`}</code>
					</pre>
				</div>
			) : (
				<button
					type="button"
					className={button}
					disabled={busy}
					onClick={() => update()}
				>
					Create 90-day read-only token
				</button>
			)}
			{error && <p role="alert">{error}</p>}
			{tokens.length > 0 && (
				<ul
					aria-label="Team access tokens"
					className="divide-border w-full divide-y"
				>
					{tokens.map(({ id, status, expiresAt }) => (
						<li
							key={id}
							className="flex flex-wrap items-center justify-between gap-2 py-2"
						>
							<span>
								<code className={TYPE.metaMono}>{id}</code> ·{' '}
								{STATUS_LABEL[status]}
								{status !== 'revoked' && (
									<>
										{' · '}
										{status === 'expired' ? 'Expired' : 'Expires'}{' '}
										{new Date(expiresAt).toLocaleDateString()}
									</>
								)}
							</span>
							{status === 'active' && (
								<button
									type="button"
									className={button}
									disabled={busy}
									onClick={() => update(id)}
								>
									Revoke<span className="sr-only"> token {id}</span>
								</button>
							)}
						</li>
					))}
				</ul>
			)}
		</div>
	)
}
