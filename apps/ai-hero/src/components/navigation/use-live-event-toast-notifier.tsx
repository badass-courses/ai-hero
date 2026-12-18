import * as React from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { api } from '@/trpc/react'
import { formatInTimeZone } from 'date-fns-tz'

import { useToast } from '@coursebuilder/ui'
import { ToastAction } from '@coursebuilder/ui/primitives/toast'

// TODO: Develop a mechanism to keep track of dismissed notifications

export const useLiveEventToastNotifier = () => {
	const { data: availableEvents } = api.events.get.useQuery()
	const { toast } = useToast()
	const params = useParams()
	const event = availableEvents?.[0]

	React.useEffect(() => {
		if (event && params.slug !== event.slug && !event.hasPurchased) {
			const eventDate =
				event.startsAt &&
				formatInTimeZone(
					new Date(event.startsAt),
					'America/Los_Angeles',
					'MMMM do',
				)
			toast({
				title: `New live event scheduled!`,
				// duration: Infinity,
				description: (
					<>
						<p>
							Join us for{' '}
							<strong className="text-primary">{event.title}</strong>
							{eventDate && ` on ${eventDate}`}.
						</p>
						<p>
							<strong>{event.quantityAvailable} spots left.</strong>
						</p>
					</>
				),
				action: (
					<ToastAction altText="Learn more" asChild>
						<Link href={`/events/${event.slug}`}>Learn more</Link>
					</ToastAction>
				),
			})
		}
	}, [event, params.slug, toast])
}
