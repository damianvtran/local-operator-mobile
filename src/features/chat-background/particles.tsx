import {
	Defs,
	G,
	LinearGradient,
	Path,
	Stop,
	Text,
	Use,
} from "react-native-svg";
import type { ResolvedEffect } from "./model";
import {
	type Frame,
	Plane,
	path,
	randomSequence,
	round,
	shift,
	Texture,
} from "./plane";

const GLYPHS = "0123456789ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎ";
const LEAF =
	"M0 10Q-1 5-2 4L-8 3L-6 1L-10 -4L-4 -3L-5 -7L-2 -6L0 -12L2 -6L5 -7L4 -3L10 -4L6 1L8 3L2 4Z";

// One native run per trail, including its fade. Glyphs are text nodes, not
// markup, and the alphabet never leaves the app or enters a URL.
function Rain({
	w,
	h,
	effect,
	plane,
	id,
	colors,
}: Frame & { effect: ResolvedEffect; plane: number }) {
	const {
		density = 68,
		size = 16,
		characters = GLYPHS,
		color = colors.accent,
	} = effect;
	const alphabet = Array.from(characters);
	const columns = Math.min(180, Math.ceil(w / (size * 1.25)));
	const random = randomSequence(37 + plane);
	return (
		<>
			<LinearGradient id={`${id}fade`} x1="0%" x2="0%" y1="0%" y2="100%">
				<Stop offset="0" stopColor={color} stopOpacity=".06" />
				<Stop offset=".9" stopColor={color} stopOpacity=".66" />
				<Stop offset="1" stopColor={color} />
			</LinearGradient>
			{Array.from({ length: columns }, (_, i) => {
				if (i % 3 !== plane || random() * 100 > density) return null;
				// Native SVG anchors the whole run, not each absolute glyph.
				const x = round(((i + 0.5) * w) / columns - size * 0.3);
				const y = random() * h;
				const cells = Array.from(
					{
						length: Math.min(
							Math.ceil(8 + 16 * random()),
							Math.floor(h / size),
						),
					},
					(_, j) => ({
						char: alphabet[Math.floor(random() * alphabet.length)],
						y: round(y - j * size),
					}),
				);
				return (
					<Text
						key={x}
						x={cells.map(() => x)}
						y={cells.map((cell) => cell.y)}
						textAnchor="start"
						fontSize={size * 0.9}
						fill={`url(#${id}fade)`}
					>
						{cells.map((cell) => cell.char).join("")}
					</Text>
				);
			})}
		</>
	);
}

function Flakes({
	w,
	h,
	colors: c,
	effect,
	plane,
}: Frame & { effect: ResolvedEffect; plane: number }) {
	const random = randomSequence(117 + plane * 563);
	const { type, color, density = 68, size = 16 } = effect;
	const depth = plane / 2;
	if (type === "leaves") {
		const count = Math.ceil((w * h) / 64000);
		return (
			<>
				{Array.from({ length: count }, () => {
					const x = round(random() * w);
					const y = round(random() * h);
					const scale = 0.48 + depth * 0.54;
					return (
						<G
							key={`${x}-${y}`}
							transform={`translate(${x} ${y}) rotate(${round(random() * 360)}) scale(${scale} ${scale * (0.6 + random())})`}
							opacity={0.55 + 0.4 * Math.abs((2 * x) / w - 1)}
						>
							<Path
								d={random() < 0.5 ? LEAF : "M0 -10Q11 1 0 8Q-11 1 0 -10"}
								fill={random() < 0.5 ? c.danger : c.warning}
							/>
							<Path d="M0 -6V10" stroke={c.sunken} strokeWidth={0.7} />
						</G>
					);
				})}
			</>
		);
	}
	const snow = type === "snow";
	const count = Math.ceil(
		(snow
			? Math.min(240, (w * h) / 7200)
			: Math.min(480, (w * h * density) / 300000)) / 3,
	);
	const radius = snow
		? 0.65 + depth ** 2 * 0.9
		: ((0.55 + depth ** 3 * 1.35) * size) / 16;
	return (
		<Path
			d={path(
				count,
				() => `M${round(random() * w)} ${round(random() * h)}h.01`,
			)}
			strokeLinecap="round"
			strokeWidth={radius * 2}
			opacity={0.38 + depth * 0.55}
			stroke={snow ? c.ink : (color ?? c.accent)}
		/>
	);
}

// Three depth planes replace a timer per particle. Wrap the same geometry
// on both sides of the viewport so a loop never restarts from a bare canvas.
export function Particles({
	effect,
	...frame
}: Frame & { effect: ResolvedEffect }) {
	const { w, h } = frame;
	const stars = effect.type === "stars";
	const rain = effect.type === "rain";
	return (
		<>
			{[0, 1, 2].map((plane) => {
				const id = frame.id + plane;
				const velocity = stars
					? 1 + 3 * plane
					: rain
						? 40 + 31 * plane
						: 14 + 13 * plane;
				// Subnormal JSON numbers are valid, but would produce an infinite
				// native duration. At this scale slower than one pixel a day is still.
				const speed = Math.max(effect.speed || 1, 1e-7);
				const length = stars ? w : h;
				const drift = rain ? 0 : 8 + plane * 4;
				const phase = (p: number, wind: number) => ({
					...shift(
						stars ? length * (p - 1) : wind,
						stars ? wind : length * (p - 1),
					),
					opacity: stars && wind > 0 ? 0.48 : 1,
				});
				return (
					<Plane
						key={id}
						linear
						duration={(length * 1000) / (velocity * speed)}
						style={{ width: stars ? w * 2 : w, height: stars ? h : h * 2 }}
						frames={{
							from: phase(0, 0),
							"25%": phase(0.25, drift),
							"50%": phase(0.5, 0),
							"75%": phase(0.75, -drift),
							to: phase(1, 0),
						}}
					>
						<Texture width={stars ? w * 2 : w} height={stars ? h : h * 2}>
							<Defs>
								<G id={id}>
									{rain ? (
										<Rain {...frame} id={id} effect={effect} plane={plane} />
									) : (
										<Flakes {...frame} effect={effect} plane={plane} />
									)}
								</G>
							</Defs>
							<Use href={`#${id}`} />
							<Use href={`#${id}`} x={stars ? w : 0} y={stars ? 0 : h} />
							{/* Trails can start above the tile. Include the next one's leading tail. */}
							{rain && <Use href={`#${id}`} y={2 * h} />}
						</Texture>
					</Plane>
				);
			})}
		</>
	);
}
