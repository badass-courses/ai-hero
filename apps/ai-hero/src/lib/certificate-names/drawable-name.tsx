import { loadHarfbuzz } from './load-harfbuzz'
import { joinAccents, shapeName } from './shape-name'

// Room around the letters, for tall ones and for accents that stick out.
const PADDING = 0.6
// Where our fonts put the baseline in a line as high as the letters.
const BASELINE = 0.85

/**
 * What to put in a certificate for a name: the name itself, or the finished
 * letters for a script that the picture library can't write.
 */
export async function drawableName(
	fullName: string,
	{
		color,
		size,
		maxWidth,
	}: {
		color: string
		size: number
		maxWidth: number
	},
) {
	const name = joinAccents(fullName)
	const runs = await shapeName(name, loadHarfbuzz)
	if (!runs) return name

	// A guess for text, since only the picture library can measure that.
	const width = runs.reduce(
		(sum, run) => sum + ('text' in run ? roughWidth(run.text) : run.width),
		0,
	)
	const em = Math.min(size, maxWidth / width)
	const padding = PADDING * em

	return (
		<div style={{ display: 'flex', fontSize: em, lineHeight: 1 }}>
			{runs.map((run, index) =>
				'text' in run ? (
					<span key={index}>{run.text.replace(/^ | $/g, '\u00a0')}</span>
				) : (
					<svg
						key={index}
						width={run.width * em + 2 * padding}
						height={em + 2 * padding}
						viewBox={[
							0,
							0,
							run.width * em + 2 * padding,
							em + 2 * padding,
						].join(' ')}
						style={{ margin: -padding, flexShrink: 0 }}
					>
						{run.glyphs.map(({ d, x, y, scale }, glyph) => (
							<path
								key={glyph}
								d={d}
								fill={color}
								transform={`translate(${padding + x * em} ${
									padding + (BASELINE - y) * em
								}) scale(${scale * em} ${-scale * em})`}
							/>
						))}
					</svg>
				),
			)}
		</div>
	)
}

const roughWidth = (text: string) =>
	Array.from(text).reduce((sum, char) => sum + (char < '\u0250' ? 0.7 : 1), 0)
