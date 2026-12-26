'use client'

// Lesson pages load this through the course's layout, so keep pricing out of it.
import * as React from 'react'
import { createPortal } from 'react-dom'

const TextSlots = React.createContext<{
	slots: HTMLElement[]
	add: (slot: HTMLElement) => () => void
}>({ slots: [], add: () => () => {} })

/** Wraps a course's pages, so the card can fill the buy buttons in the text. */
export function TextBuySlots({ children }: { children: React.ReactNode }) {
	const [slots, setSlots] = React.useState<HTMLElement[]>([])
	const add = React.useCallback((slot: HTMLElement) => {
		setSlots((all) => [...all, slot])
		return () => setSlots((all) => all.filter((other) => other !== slot))
	}, [])
	const value = React.useMemo(() => ({ slots, add }), [slots, add])
	return <TextSlots.Provider value={value}>{children}</TextSlots.Provider>
}

/** A buy button in the page's text. The card fills it, like the phone bar's. */
export function TextBuyButton() {
	const { add } = React.useContext(TextSlots)
	const ref = React.useRef<HTMLDivElement>(null)
	React.useEffect(() => (ref.current ? add(ref.current) : undefined), [add])
	return <div ref={ref} data-text-buy="" />
}

/** Renders into every buy button in the page's text. */
export function InPageText({ children }: { children: React.ReactNode }) {
	const { slots } = React.useContext(TextSlots)
	return slots.map((slot, i) => createPortal(children, slot, String(i)))
}
