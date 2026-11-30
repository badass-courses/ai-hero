import React from 'react'
import { AnnotationHandler } from 'codehike/code'

/**
 * `// !collapse(1:N) label`: N lines the reader sees as one closed line
 * (`// imports (3 lines)`) and can open. The copy button still copies them:
 * the example is complete, only folded. The Sandcastle docs write these as
 * `// #region` folds (see `foldMarkers` in lib/sandcastle-docs.ts).
 */
export const collapse: AnnotationHandler = {
	name: 'collapse',
	Block: ({ annotation, children }) => {
		const lines = annotation.toLineNumber - annotation.fromLineNumber + 1
		const label = annotation.query || 'folded'
		return (
			<details className="group/collapse">
				{/* The 2px border and px-2 line it up with `mark`'s code lines. */}
				<summary className="text-muted-foreground hover:text-foreground cursor-pointer select-none list-none border-l-2 border-transparent px-2 [&::-webkit-details-marker]:hidden">
					<span className="group-open/collapse:hidden">
						{`// ${label} (${lines} line${lines === 1 ? '' : 's'})`}
					</span>
					<span className="hidden group-open/collapse:inline">{`// ${label}`}</span>
				</summary>
				{children}
			</details>
		)
	},
}
