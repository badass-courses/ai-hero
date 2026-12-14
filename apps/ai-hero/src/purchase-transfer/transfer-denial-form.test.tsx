import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { TransferDenialNotice, withDenialMessage } from './transfer-denial-form'
import { TRANSFER_DENIAL_MESSAGES } from './transfer-lifecycle'
import { isTransferDenialResult } from './transfer-result'

describe('transfer denial notice', () => {
	it.each(Object.entries(TRANSFER_DENIAL_MESSAGES))(
		'renders the %s message inline as an alert',
		(code, message) => {
			expect(isTransferDenialResult({ ok: false, code, message })).toBe(true)
			const html = renderToStaticMarkup(<TransferDenialNotice message={message} />)
			expect(html).toContain('role="alert"')
			expect(html).toContain(message.replace(/'/g, '&#x27;'))
		},
	)

	it('renders nothing without a denial', () => {
		expect(renderToStaticMarkup(<TransferDenialNotice message={null} />)).toBe('')
	})

	it('does not mistake a successful result for a denial', () => {
		expect(isTransferDenialResult({ ok: true, transfer: {} })).toBe(false)
	})
})

describe('withDenialMessage (cancel and initiate on the invoice page)', () => {
	it('keeps a refused cancel as the shown message and returns it, never throws', async () => {
		const shown: Array<string | null> = []
		const denial = {
			ok: false as const,
			code: 'invalid_state' as const,
			message: 'This transfer is not available',
		}
		const cancel = withDenialMessage(async () => denial, (m) => shown.push(m))
		await expect(cancel({ purchaseUserTransferId: 'put_1' })).resolves.toBe(
			denial,
		)
		expect(shown).toEqual([null, 'This transfer is not available'])
	})

	it('clears the message on success', async () => {
		const shown: Array<string | null> = []
		const cancel = withDenialMessage(
			async () => ({ ok: true as const, transfer: {} }),
			(m) => shown.push(m),
		)
		await cancel({ purchaseUserTransferId: 'put_1' })
		expect(shown).toEqual([null])
	})

	it('lets an unexpected failure throw', async () => {
		const cancel = withDenialMessage(
			async () => {
				throw new Error('boom')
			},
			() => {},
		)
		await expect(cancel({})).rejects.toThrow('boom')
	})
})
