import {
	Circle,
	ClipPath,
	Defs,
	G,
	LinearGradient,
	Path,
	RadialGradient,
	Rect,
	Stop,
} from "react-native-svg";
import {
	type Frame,
	Plane,
	path,
	randomSequence,
	round,
	shift,
	Texture,
} from "./plane";

function Sunset({ colors: c, w, h, id }: Frame) {
	const random = randomSequence();
	const radius = h * 0.27;
	const cx = w / 2;
	const disc = h * 0.545;
	const mountains = (layer: number) =>
		path(27, (i) => {
			const x = ((i - 13) * w) / 24;
			const y =
				h * (0.95 + layer * 0.04) -
				Math.abs(x) * (0.25 + random() * 0.42) * (1 - layer * 0.42);
			return `${i ? "L" : "M"}${round(cx + x)} ${round(y)}`;
		});
	return (
		<Texture width={w} height={h}>
			<Defs>
				<RadialGradient id={`${id}haze`} cx="50%" cy="68%" rx="63%" ry="70%">
					<Stop offset="0" stopColor={c["accent-active"]} stopOpacity=".66" />
					<Stop offset="1" stopColor={c["accent-active"]} stopOpacity="0" />
				</RadialGradient>
				<LinearGradient id={`${id}sun`} x1="0%" x2="0%" y1="0%" y2="100%">
					<Stop offset="0" stopColor={c.warning} />
					<Stop offset=".45" stopColor={c.danger} />
					<Stop offset="1" stopColor={c["accent-active"]} />
				</LinearGradient>
				<ClipPath id={`${id}bands`}>
					<Path
						d={`M0 0H${w}V${h * 0.494}H0Z${path(9, (i) => `M0 ${round(h * (0.5 + i * 0.0375))}h${w}v${round(h * (0.033 - i * 0.0033))}H0Z`)}`}
					/>
				</ClipPath>
			</Defs>
			<Rect width={w} height={h} fill={`url(#${id}haze)`} />
			<Path
				d={path(
					42,
					() => `M${round(w * random())} ${round(h * 0.74 * random())}h1`,
				)}
				stroke={c.ink}
				strokeLinecap="round"
				opacity={0.6}
			/>
			<Circle
				cx={cx}
				cy={disc}
				r={radius}
				fill={`url(#${id}sun)`}
				clipPath={`url(#${id}bands)`}
				opacity={0.8}
			/>
			{[0, 1].map((layer) => (
				<Path
					key={layer}
					d={`${mountains(layer)} L${w + 3} ${h}H-3Z`}
					fill={c.canvas}
					fillOpacity={0.91}
					stroke={layer ? c["accent-alt"] : c["accent-active"]}
					strokeWidth={1.4}
				/>
			))}
		</Texture>
	);
}

function Skyline({ colors: c, w, h, id }: Frame) {
	const random = randomSequence();
	const skyline = path(24, (i) => {
		const x = round((w / 24) * i);
		const y = round(h * (0.54 + 0.36 * random()));
		const width = round(w / 29);
		return `M${x} ${h}V${y + 6}l5 -6h${width - 5}V${h}M${x + 5} ${y}V${h}M${x + 7} ${y + 5}h${Math.max(1, width - 10)}`;
	});
	return (
		<Texture width={w} height={h}>
			<Defs>
				<LinearGradient id={`${id}city`} x1="0%" x2="0%" y1="0%" y2="100%">
					<Stop offset="0" stopColor={c.info} stopOpacity="0" />
					<Stop offset="1" stopColor={c.info} stopOpacity=".42" />
				</LinearGradient>
			</Defs>
			<Rect y={h * 0.3} width={w} height={h * 0.7} fill={`url(#${id}city)`} />
			<Path
				d={skyline}
				stroke={c.info}
				strokeWidth={0.85}
				fill={c.canvas}
				fillOpacity={0.65}
				opacity={0.8}
			/>
		</Texture>
	);
}

// A projected light cycle course: the two edges of a wall share the same
// joints and the same bank into a turn. The distant skyline moves less.
function Wall({ colors: c, w, h, id, gold }: Frame & { gold: boolean }) {
	const color = gold ? c.warning : c.accent;
	const bank = gold ? w * 0.22 : -w * 0.22;
	const edge = `M${-w * 0.28} ${h * 0.1}L${w * 0.31} ${h * 0.46}V${h * 0.59}L${-w * 0.28} ${h * 0.93}Z`;
	return (
		<Plane
			duration={8000}
			frames={{
				from: shift(0, 0),
				"25%": shift(bank, 0),
				"50%": shift(0, 0),
				"75%": shift(-bank, 0),
				to: shift(0, 0),
			}}
		>
			<Texture width={w} height={h}>
				<Defs>
					<LinearGradient
						id={`${id}wall${Number(gold)}`}
						x1="0%"
						y1="0%"
						x2="0%"
						y2="100%"
					>
						<Stop offset="0" stopColor={color} stopOpacity=".45" />
						<Stop offset=".48" stopColor={c.canvas} stopOpacity=".92" />
						<Stop offset="1" stopColor={color} stopOpacity=".32" />
					</LinearGradient>
				</Defs>
				<G transform={gold ? `translate(${w} 0) scale(-1 1)` : undefined}>
					<Path
						d={edge}
						fill={`url(#${id}wall${Number(gold)})`}
						stroke={color}
						strokeWidth={9}
						strokeOpacity={0.15}
					/>
					<Path d={edge} fill="none" stroke={color} strokeWidth={2} />
					<Path
						d={path(7, (i) => {
							const p = 1 - 1 / (1 + i * 1.25);
							return `M${round(w * 0.31 * p)} ${round(h * (0.27 + p * 0.19))}V${round(h * (0.77 - p * 0.18))}`;
						})}
						stroke={color}
						opacity={0.55}
					/>
					<Path
						d={`M0 ${h * 0.28}L${w * 0.31} ${h * 0.465} M0 ${h * 0.755}L${w * 0.31} ${h * 0.585}`}
						stroke={c.ink}
						opacity={0.65}
					/>
				</G>
			</Texture>
		</Plane>
	);
}

export function Arcade({ tron, ...frame }: Frame & { tron: boolean }) {
	const { colors: c, w, h, id } = frame;
	const horizon = h * (tron ? 0.54 : 0.56);
	const depth = h - horizon;
	const pitch = Math.max(w / 9, h / 7);
	const speed = tron ? 8 : 12;
	// Sample the desktop's projected spacing (z -> 3 / (3 + z)). Each
	// crossbar wraps offscreen with zero opacity, no per-frame path work.
	const row = (z: number) => ({
		...shift(0, (depth * 3) / (3 + z)),
		opacity: Math.min(0.8, (10 - z) * 0.2),
	});
	return (
		<>
			{tron ? (
				<Plane
					duration={8000}
					frames={{
						from: shift(0, 0),
						"25%": shift(w * 0.08, 0),
						"50%": shift(0, 0),
						"75%": shift(-w * 0.08, 0),
						to: shift(0, 0),
					}}
					style={{ left: -w * 0.1, width: w * 1.2 }}
				>
					<Skyline {...frame} w={w * 1.2} h={horizon} />
				</Plane>
			) : (
				<Sunset {...frame} h={horizon} />
			)}
			<Texture width={w} height={depth} top={horizon}>
				<Defs>
					<LinearGradient id={id} x1="0%" x2="0%" y1="0%" y2="100%">
						<Stop offset="0" stopColor={c.info} stopOpacity="0" />
						<Stop offset=".26" stopColor={tron ? c.accent : c["accent-alt"]} />
						<Stop offset="1" stopColor={c.info} />
					</LinearGradient>
				</Defs>
				<Path
					d={path(
						37,
						(i) => `M${w / 2} 0L${round(w / 2 + (i - 18) * pitch)} ${depth}`,
					)}
					fill="none"
					stroke={`url(#${id})`}
					opacity={0.78}
					strokeWidth={1.15}
				/>
				<Path d={`M0 1H${w}`} stroke={c.info} strokeWidth={1.5} />
			</Texture>
			{Array.from({ length: 10 }, (_, i) => -i * speed * 100).map((delay) => (
				<Plane
					key={delay}
					linear
					duration={speed * 1000}
					delay={delay}
					frames={{
						from: row(10),
						"30%": row(7),
						"60%": row(4),
						"80%": row(2),
						"90%": row(1),
						"95%": row(0.5),
						to: row(0),
					}}
					style={{
						top: horizon,
						height: 1.4,
						backgroundColor: tron ? c.info : c.accent,
					}}
				/>
			))}
			{tron && (
				<>
					<Wall {...frame} gold={false} />
					<Wall {...frame} gold />
				</>
			)}
		</>
	);
}
