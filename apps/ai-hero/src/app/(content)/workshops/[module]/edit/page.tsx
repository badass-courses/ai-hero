import { subject } from '@casl/ability'
import * as React from 'react'
import type { Metadata, ResolvingMetadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import LayoutClient from '@/components/layout-client'
import { getWorkshop } from '@/lib/workshop-read.server'
import { getCachedMinimalWorkshop } from '@/lib/workshops-query'
import { getServerAuthSession } from '@/server/auth'

import { EditWorkshopClient } from './edit-workshop-client'

export const dynamic = 'force-dynamic'

const toIso = (value: unknown) =>
	value instanceof Date ? value.toISOString() : value

const firstParam = (value: string | string[] | undefined) =>
	Array.isArray(value) ? value[0] : value

export async function generateMetadata(
	props: {
		params: Promise<{ module: string }>
	},
	parent: ResolvingMetadata,
): Promise<Metadata> {
	const params = await props.params
	const workshop = await getCachedMinimalWorkshop(params.module)

	if (!workshop) {
		return parent as Metadata
	}

	return {
		title: `Edit ${workshop.fields?.title}`,
	}
}

export default async function EditWorkshopPage(props: {
	params: Promise<{ module: string }>
	searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
	const params = await props.params
	const searchParams = await props.searchParams
	const { ability } = await getServerAuthSession()

	if (!ability.can('update', 'Content')) {
		redirect('/login')
	}

	const workshop = await getWorkshop(params.module)

	if (!workshop) {
		notFound()
	}
	// Per record, not per type: a contributor may open only their own (sec-050).
	if (ability.cannot('update', subject('Content', workshop))) {
		notFound()
	}

	// Serialize Date instances (createdAt/updatedAt from the DB driver) to ISO
	// strings before crossing the RSC boundary — same toIso pattern as the post
	// edit page; the editor's changed-indicator accepts strings and Dates alike.
	const clientWorkshop = {
		...workshop,
		createdAt: toIso(workshop.createdAt),
		updatedAt: toIso(workshop.updatedAt),
		deletedAt: toIso(workshop.deletedAt),
	} as typeof workshop

	return (
		<LayoutClient withFooter={false}>
			<EditWorkshopClient
				key={workshop.fields.slug}
				workshop={clientWorkshop}
				// Seed the editor's tab/panel from the URL server-side so SSR
				// renders the same tab the client will (no hydration mismatch).
				initialTab={firstParam(searchParams.tab)}
				initialPanel={firstParam(searchParams.panel)}
			/>
		</LayoutClient>
	)
}
