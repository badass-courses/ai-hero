/**
 * Masks email addresses in what we log. An address keeps its first letter and
 * its domain, wherever it sits: `sam@example.com` becomes `s***@example.com`.
 *
 * `log` runs every line through this, so a call can't leak one by accident.
 * It's a net: log the user id, not the address.
 *
 * The rules are the ones in `@coursebuilder/utils/clean-log`, which cleans the
 * lines our packages write. That one also shortens errors. This one changes
 * nothing but the addresses.
 */

// An address, plain or as written in a link. The lengths are capped so that long
// text without an address stays quick to read. The last part has to be letters:
// `axios@1.21.1` isn't an address.
const EMAIL =
	/([\p{L}\p{N}_])[\p{L}\p{M}\p{N}_.+%'-]{0,63}(@|%(?:25)*40)((?:[\p{L}\p{M}\p{N}-]{1,63}\.){1,8}\p{L}[\p{L}\p{M}\p{N}-]{1,62})/giu

// Some older addresses have a space in them. That only shows where the address
// stands alone: in quotes, the way MySQL writes a value, or in its own field.
const QUOTED =
	/'([\p{L}\p{N}_])[^'@]{0,63}(@(?:[\p{L}\p{M}\p{N}-]{1,63}\.){1,8}\p{L}[\p{L}\p{M}\p{N}-]{1,62}\.?')/gu
const EMAIL_FIELD = /^to$|e-?mail(?:[-_]?address)?$/i
// Only for text with an `@`. Without one it tries every way to split the blanks.
const WHOLE = /^\s*(.?)[^@]*@/su

/** Text with the addresses in it masked. Other text comes back as it was. */
export function maskAddresses(text: string): string {
	return text.includes('@') || /%(?:25)*40/.test(text)
		? text.replace(QUOTED, "'$1***$2").replace(EMAIL, '$1***$2$3')
		: text
}

/** For `JSON.stringify`: masks addresses in every value and in every key. */
export function maskAddressesReplacer(key: string, value: unknown): unknown {
	if (typeof value === 'string') {
		return maskAddresses(
			EMAIL_FIELD.test(key) && value.includes('@')
				? value.replace(WHOLE, '$1***@')
				: value,
		)
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return value
	}
	if (Object.keys(value).every((name) => maskAddresses(name) === name)) {
		return value
	}
	return Object.fromEntries(
		Object.entries(value).map(([name, item]) => [maskAddresses(name), item]),
	)
}
