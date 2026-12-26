import * as React from 'react'
import { Suspense } from 'react'
import type { Metadata } from 'next'
import { revalidatePath } from 'next/cache'
import { cookies, headers } from 'next/headers'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Logo } from '@/components/brand/logo'
import LayoutClient from '@/components/layout-client'
import { courseBuilderAdapter, db } from '@/db'
import { coupon } from '@/db/schema'
import { env } from '@/env.mjs'
import { getCompletedTransfersForPurchase } from '@/lib/invoice-access'
import {
	canEditInvoice as canEditInvoiceRule,
	canViewInvoice,
	pickOriginTransfer,
	resolveInvoicePayer,
	invoiceDisplayAmount,
} from '@/lib/invoice-access-rules'
import { drizzleInvoiceSettingsDataSource } from '@/lib/invoice-settings'
import { formatInvoiceAmount } from '@/lib/invoice-amounts'
import { INVOICE_ISSUER_LINES } from '@/lib/invoice-issuer'
import {
	drizzleInvoiceLinkDataSource,
	invoiceLinkConfiguration,
} from '@/lib/invoice-links'
import {
	INVOICE_LINK_COOKIE,
	invoiceLinkSecretUsable,
	verifyInvoiceLinkToken,
} from '@/lib/invoice-link-token'
import { InvoiceShareControls } from './_components/invoice-share-controls'
import {
	canViewPurchaseInvoice,
	getTeamPurchasesForMember,
} from '@/lib/team-purchases'
import {
	cancelPurchaseTransfer,
	getPurchaseTransferForPurchaseId,
	initiatePurchaseTransfer,
} from '@/purchase-transfer/purchase-transfer-actions'
import { getServerAuthSession } from '@/server/auth'
import {
	InvoiceDetailsDisplay,
	InvoiceDetailsEditor,
	InvoiceDetailsReadOnly,
} from './_components/invoice-details-editor'
import { format, fromUnixTime } from 'date-fns'
import { eq } from 'drizzle-orm'
import { ChevronLeft, MailIcon } from 'lucide-react'
import Stripe from 'stripe'

import { InvoicePrintButton } from '@coursebuilder/commerce-next/invoices/invoice-print-button'
import {
	TransferDenialMessage,
	TransferDenialRoot,
} from '@/purchase-transfer/transfer-denial-form'
import * as PurchaseTransfer from '@coursebuilder/commerce-next/post-purchase/purchase-transfer'
import { Button } from '@coursebuilder/ui'

export const metadata: Metadata = {
	robots: { index: false, follow: false },
	referrer: 'strict-origin',
}

const stripe = new Stripe(env.STRIPE_SECRET_TOKEN!, {
	apiVersion: '2024-06-20',
})

async function getChargeDetails(merchantChargeId: string) {
	const { getProduct, getPurchaseForStripeCharge, getMerchantCharge } =
		courseBuilderAdapter

	const merchantCharge = await getMerchantCharge(merchantChargeId)

	if (merchantCharge && merchantCharge.identifier) {
		const charge = await stripe.charges.retrieve(merchantCharge.identifier, {
			expand: ['refunds'],
		})

		const purchase = await getPurchaseForStripeCharge(merchantCharge.identifier)
		const bulkCoupon =
			purchase &&
			purchase.bulkCouponId &&
			(await db.query.coupon.findFirst({
				where: eq(coupon.id, purchase.bulkCouponId),
			}))

		const merchantSession = purchase?.merchantSessionId
			? await db.query.merchantSession.findFirst({
					where: (merchantSession, { eq }) =>
						eq(merchantSession.id, purchase.merchantSessionId as string),
				})
			: null

		let quantity = 1
		if (
			merchantSession?.identifier &&
			merchantSession.identifier.startsWith('cs_')
		) {
			// Only retrieve if it's a real checkout session (cs_ prefix).
			// Invoice-originated purchases store an invoice ID (in_ prefix) here.
			const checkoutSession = await stripe.checkout.sessions.retrieve(
				merchantSession.identifier,
				{ expand: ['line_items'] },
			)

			quantity = checkoutSession.line_items?.data[0]?.quantity || 1
		} else if (bulkCoupon) {
			quantity = bulkCoupon.maxUses
		}

		const product = purchase?.productId
			? await getProduct(purchase?.productId)
			: null

		// A redeemed team seat is not the buyer's invoice, even if a charge id
		// were ever attached to it.
		if (
			product &&
			charge.status === 'succeeded' &&
			purchase &&
			!purchase.redeemedBulkCouponId
		) {
			return {
				state: 'SUCCESS' as const,
				result: {
					product,
					charge,
					quantity,
					bulkCoupon,
					purchaseId: purchase.id,
					purchaseUserId: purchase.userId,
					billingUserId: merchantCharge.userId,
				},
			}
		}
	}

	return {
		state: 'FAILED' as const,
		error: 'Unable to lookup the charge and related entities',
	}
}

const Invoice = async (props: {
	params: Promise<{ merchantChargeId: string }>
}) => {
	const params = await props.params
	await headers()
	const chargeDetails = await getChargeDetails(params.merchantChargeId)

	if (chargeDetails?.state !== 'SUCCESS') {
		redirect('/invoices')
	}
	const { session } = await getServerAuthSession()
	const viewerUserId = session?.user?.id
	const managedTeamPurchases = viewerUserId
		? await getTeamPurchasesForMember(viewerUserId)
		: []
	const transfers = await getCompletedTransfersForPurchase(
		chargeDetails.result.purchaseId,
	)
	const originTransfer = pickOriginTransfer(transfers)
	const payerUserId = resolveInvoicePayer({
		chargeUserId: chargeDetails.result.billingUserId,
		transfers,
	})
	// Normal billing authorization is independent of link/cookie availability.
	const canEditInvoice = canViewPurchaseInvoice(
		viewerUserId,
		{
			id: chargeDetails.result.purchaseId,
			userId: chargeDetails.result.purchaseUserId,
			billingUserId: chargeDetails.result.billingUserId,
			transfers,
		},
		managedTeamPurchases,
	)

	// Viewing is wider than editing: the original payer and the current holder
	// may both see the invoice. Editing stays with the billing owner or a team
	// manager, which settings and share-link actions enforce on their own.
	const canViewByOwnership =
		!canEditInvoice && viewerUserId
			? canViewInvoice({
					viewerId: viewerUserId,
					purchaseUserId: chargeDetails.result.purchaseUserId,
					payerUserId,
					transfer: originTransfer,
				})
			: false

	if (!canEditInvoice && !canViewByOwnership) {
		const token = (await cookies()).get(INVOICE_LINK_COOKIE)?.value
		const { secret } = invoiceLinkConfiguration()
		if (!invoiceLinkSecretUsable(secret) || !token) redirect('/invoices')
		const linkVersion = await drizzleInvoiceLinkDataSource.loadVersion(
			chargeDetails.result.purchaseId,
			params.merchantChargeId,
		)
		if (
			!verifyInvoiceLinkToken({
				token,
				chargeId: params.merchantChargeId,
				linkVersion,
				secret,
			})
		)
			redirect('/invoices')
	}

	const isPurchaseOwner = Boolean(
		viewerUserId && viewerUserId === chargeDetails.result.purchaseUserId,
	)
	const isBillingOwner = canEditInvoiceRule({
		viewerId: viewerUserId,
		payerUserId: chargeDetails.result.billingUserId,
		holderUserId: chargeDetails.result.purchaseUserId,
		transfers,
	})
	// Transferring is a right of holding the purchase, not of paying for it:
	// a holder who is not the payer can pass the purchase on, view only.
	const purchaseUserTransfers =
		isPurchaseOwner
			? await getPurchaseTransferForPurchaseId({
					id: chargeDetails.result.purchaseId,
				})
			: []

	if (chargeDetails?.state !== 'SUCCESS') {
		return null
	}

	const { charge, product, bulkCoupon, quantity } = chargeDetails.result

	const savedInvoiceSettings =
		await drizzleInvoiceSettingsDataSource.loadSettings(
			chargeDetails.result.purchaseId,
			params.merchantChargeId,
		)

	// Only printed values cross the client boundary, never account/audit IDs.
	const printableSettings = savedInvoiceSettings
		? {
				recipientName: savedInvoiceSettings.recipientName,
				companyName: savedInvoiceSettings.companyName,
				address: savedInvoiceSettings.address,
				taxId: savedInvoiceSettings.taxId,
				notes: savedInvoiceSettings.notes,
			}
		: null

	const defaultRecipient = [
		charge.billing_details.name,
		charge.billing_details.email,
	]
		.filter(Boolean)
		.join('\n')
	const InvoiceDetails = ({ children }: { children: React.ReactNode }) =>
		canEditInvoice ? (
			<InvoiceDetailsEditor
				merchantChargeId={params.merchantChargeId}
				initialSettings={printableSettings}
				defaultRecipient={defaultRecipient}
			>
				{children}
			</InvoiceDetailsEditor>
		) : (
			<InvoiceDetailsReadOnly
				initialSettings={printableSettings}
				defaultRecipient={defaultRecipient}
			>
				{children}
			</InvoiceDetailsReadOnly>
		)
	// Keep USD's existing symbol; every currency code is rendered by the markup.
	const formatAmount = (amount: number, currency: string) =>
		`${currency.toUpperCase() === 'USD' ? '$' : ''}${formatInvoiceAmount(amount, currency)}`
	const formatChargeAmount = (amount: number) =>
		formatAmount(amount, charge.currency)
	const display = invoiceDisplayAmount(charge)
	const created = fromUnixTime(charge.created)
	const date = format(created, 'MMMM d, y')
	const amountRefunded = charge.amount_refunded
	const amount = charge.amount - amountRefunded

	const instructorName = `${process.env.NEXT_PUBLIC_PARTNER_FIRST_NAME} ${process.env.NEXT_PUBLIC_PARTNER_LAST_NAME}`
	const productName = `${process.env.NEXT_PUBLIC_SITE_TITLE} by ${instructorName}`

	const emailData = `mailto:?subject=Invoice for ${product.name}&body=Invoice for ${product.name} purchase: ${`${env.NEXT_PUBLIC_URL}/invoices/${params.merchantChargeId}`}`

	return (
		<LayoutClient withContainer>
			<div className="container px-5 print:max-w-none">
				<main className="max-w-(--breakpoint-md) mx-auto w-full">
					<div className="flex flex-col justify-between pb-5 pt-10 print:hidden">
						{(canEditInvoice || canViewByOwnership) && (
							<Link
								href={
									isPurchaseOwner || isBillingOwner || canViewByOwnership
										? '/invoices'
										: '/team'
								}
								className="mb-5 inline-flex items-center gap-1 text-sm opacity-75 transition hover:opacity-100"
							>
								<ChevronLeft className="h-3 w-3" />{' '}
								{isPurchaseOwner || isBillingOwner || canViewByOwnership
									? 'Invoices'
									: 'Team'}
							</Link>
						)}
						<h1 className="font-text text-center text-lg font-medium leading-tight sm:text-left sm:text-xl">
							Your Invoice for {product.name}
						</h1>
						<div className="flex flex-col items-center gap-2 pt-3 sm:flex-row">
							<Suspense>
								<InvoicePrintButton />
							</Suspense>
							{canEditInvoice && (
								<InvoiceShareControls
									merchantChargeId={params.merchantChargeId}
								/>
							)}
							{canEditInvoice && emailData && (
								<Button asChild variant="secondary">
									<a href={emailData}>
										<span className="pr-2">Send via email</span>
										<MailIcon aria-hidden="true" className="w-5" />
									</a>
								</Button>
							)}
						</div>
					</div>
					<InvoiceDetails>
						<div className="rounded-t-md border bg-white pr-12 text-gray-900 print:break-inside-avoid print:border-none print:pr-0 print:shadow-none">
							<div className="px-10 py-16 print:py-8">
								<div className="flex w-full grid-cols-3 flex-col items-start justify-between gap-8 sm:grid sm:gap-5">
									<div className="col-span-2 flex items-center">
										<span className="font-text pl-2 text-2xl font-bold">
											<Logo className="w-40 text-black" />
										</span>
									</div>
									<div>
										<h2 className="mb-2 text-xs uppercase text-gray-500">
											From
										</h2>
										<span className="font-semibold">{productName}</span>
										{INVOICE_ISSUER_LINES.map((line) => (
											<React.Fragment key={line}>
												<br />
												{line}
											</React.Fragment>
										))}
									</div>
								</div>
								<div className="grid grid-cols-3 gap-5 pb-64 print:pb-10">
									<div className="col-span-2">
										<p className="mb-2 text-2xl font-bold">Invoice</p>
										{canEditInvoice && (
											<>
												Invoice ID: <strong>{params.merchantChargeId}</strong>
												<br />
											</>
										)}
										Created: <strong>{date}</strong>
										<br />
										Status:{' '}
										<strong>
											{charge.status === 'succeeded'
												? charge.refunded
													? 'Refunded'
													: 'Paid'
												: 'Pending'}
										</strong>
									</div>
									<div className="pt-12">
										<h2 className="mb-2 text-xs uppercase text-gray-500">
											Invoice For
										</h2>
										<InvoiceDetailsDisplay />
									</div>
								</div>
								<h2 className="sr-only">Purchase details</h2>
								{display.secondary && (
									<p>
										Line items{amountRefunded > 0 ? ' and refunds' : ''} are
										shown in {charge.currency.toUpperCase()}.
									</p>
								)}
								<table className="w-full table-auto text-left print:break-inside-avoid">
									<thead className="table-header-group">
										<tr className="table-row">
											<th scope="col">Description</th>
											<th scope="col">Unit Price</th>
											<th scope="col">Quantity</th>
											<th scope="col" className="text-right">
												Amount
											</th>
										</tr>
									</thead>
									<tbody className="print:text-xs">
										{quantity ? (
											<tr className="table-row">
												<td className="pr-5">{product.name}</td>
												<td className="pr-5">
													{charge.currency.toUpperCase()}{' '}
													{formatChargeAmount(charge.amount / quantity)}
												</td>
												<td className="pr-5">{quantity}</td>
												<td className="text-right">
													{amount === null
														? `${charge.currency.toUpperCase()} 0.00`
														: `${charge.currency.toUpperCase()} ${formatChargeAmount(amount + amountRefunded)}`}
												</td>
											</tr>
										) : (
											<tr className="table-row">
												<td>{product.name}</td>
												<td>
													{charge.currency.toUpperCase()}{' '}
													{formatChargeAmount(charge.amount)}
												</td>
												<td>1</td>
												<td className="text-right">
													{amount === null
														? `${charge.currency.toUpperCase()} 0.00`
														: `${charge.currency.toUpperCase()} ${formatChargeAmount(amount + amountRefunded)}`}
												</td>
											</tr>
										)}
										{amountRefunded > 0 && (
											<tr className="table-row">
												<td className="text-red-600">Partial Refund</td>
												<td></td>
												<td></td>
												<td className="text-right text-red-600">
													{charge.currency.toUpperCase()} -
													{formatChargeAmount(amountRefunded)}
												</td>
											</tr>
										)}
									</tbody>
								</table>
								<div className="flex flex-col items-end py-16 print:py-6">
									{display.secondary ? (
										<>
											<div>
												<span className="mr-3">Amount paid</span>
												<strong className="text-lg">
													{display.primary.currency}{' '}
													{formatAmount(
														display.primary.amount,
														display.primary.currency,
													)}
												</strong>
											</div>
											<div>
												<span className="mr-3">
													Amount received
													{amountRefunded > 0 ? ' after refunds' : ''}
												</span>
												<span>
													{display.secondary.currency}{' '}
													{formatAmount(
														display.secondary.amount,
														display.secondary.currency,
													)}
												</span>
											</div>
											{amountRefunded > 0 && (
												<p>
													Amount paid is the original payment before refunds.
												</p>
											)}
										</>
									) : (
										<div>
											<span className="mr-3">Total</span>
											<strong className="text-lg">
												{display.primary.currency}{' '}
												{formatAmount(
													display.primary.amount,
													display.primary.currency,
												)}
											</strong>
										</div>
									)}
								</div>
							</div>
						</div>
					</InvoiceDetails>
					{isPurchaseOwner &&
					!bulkCoupon &&
					purchaseUserTransfers.length > 0 ? (
						<div className="py-16 print:hidden">
							<div>
								<h2 className="text-primary pb-4 text-sm uppercase">
									Transfer this purchase to another email address
								</h2>
								<TransferDenialRoot
									onTransferInitiated={async () => {
										'use server'
										revalidatePath(`/invoices/${params.merchantChargeId}`)
									}}
									purchaseUserTransfers={purchaseUserTransfers}
									cancelPurchaseTransfer={cancelPurchaseTransfer}
									initiatePurchaseTransfer={initiatePurchaseTransfer}
								>
									<PurchaseTransfer.Available>
										<PurchaseTransfer.Description />
										<PurchaseTransfer.Form>
											<PurchaseTransfer.InputLabel />
											<PurchaseTransfer.InputEmail />
											<PurchaseTransfer.SubmitButton />
										</PurchaseTransfer.Form>
										<TransferDenialMessage />
									</PurchaseTransfer.Available>
									<PurchaseTransfer.Initiated>
										<PurchaseTransfer.Description />
										<PurchaseTransfer.Cancel />
										<TransferDenialMessage />
									</PurchaseTransfer.Initiated>
									<PurchaseTransfer.Completed>
										<PurchaseTransfer.Description />
										<TransferDenialMessage />
									</PurchaseTransfer.Completed>
								</TransferDenialRoot>
							</div>
						</div>
					) : null}
				</main>
			</div>
		</LayoutClient>
	)
}

export default Invoice
