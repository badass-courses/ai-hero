import { TIDY_ADDRESS_BOOTSTRAP } from '@/lib/tidy-address'

/**
 * For an unknown page Next can send an empty document and build the whole page
 * in the browser, where a script in the head doesn't run. This does it instead.
 * Next loads this file before it reads the address.
 */
if (!window.aihAddressTidied) {
	const script = document.createElement('script')
	script.textContent = TIDY_ADDRESS_BOOTSTRAP
	document.head.append(script)
}
