declare module 'bidi-js' {
	export default function bidiFactory(): {
		getEmbeddingLevels(text: string): { levels: Uint8Array }
		getMirroredCharacter(char: string): string | null
	}
}

// Only what we use.
declare module 'harfbuzzjs/hbjs.js' {
	type Font = { glyphToPath(glyph: number): string }
	type Glyph = { g: number; ax: number; dx: number; dy: number }
	type Buffer = {
		addText(text: string): void
		guessSegmentProperties(): void
		setDirection(direction: 'ltr' | 'rtl'): void
		json(): Glyph[]
	}
	export default function hbjs(instance: WebAssembly.Instance): {
		createBlob(font: ArrayBuffer): object
		createFace(
			blob: object,
			index: number,
		): { upem: number; collectUnicodes(): Uint32Array }
		createFont(face: object): Font
		createBuffer(): Buffer
		shape(font: Font, buffer: Buffer): void
	}
}
