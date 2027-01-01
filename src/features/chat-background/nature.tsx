import {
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

// A bright canopy or waterline over a shared fan of fading, drifting shafts.
// Keep the glints attached to their source, away from the reading column.
export function Sunlight({
	forest,
	colors: c,
	w,
	h,
	id,
}: Frame & { forest: boolean }) {
	const random = randomSequence();
	const light = forest ? c.warning : c.info;
	const sun = w * (forest ? 0.72 : 0.35);
	const crown = Math.min(forest ? 215 : 162, h * 0.28, w * 0.3);
	const fan = (count: number) =>
		path(count, (i) => {
			const direction = random() - 0.5;
			const start = sun + direction * w * (forest ? 0.28 : 0.44);
			const width =
				w * (i % 3 ? 0.03 + random() * 0.04 : 0.14 + random() * 0.08);
			const end =
				start +
				(direction * (forest ? 0.54 : 0.92) + (forest ? -0.23 : 0.11)) * w;
			const length = h * (0.44 + 0.54 * random());
			return `M${round(start)} 0h${round(width * 0.2)}L${round(end + width)} ${round(length)}H${round(end)}Z`;
		});
	const foliage = (count: number) =>
		path(count, () => {
			const x = round(random() * w * 1.15);
			const y = round(random() ** 2 * crown * 0.9);
			const side = x < sun ? 1 : -1;
			const rise = round(5 + random() * 10);
			return `M${x} ${y}q${side * 12} -3 ${side * 17} ${rise}q${-side * 12} 3 ${-side * 17} ${-rise}Z`;
		});
	const crests = () =>
		path(140, () => {
			const x = round(random() * w * 1.15);
			const y = round(random() ** 2 * crown);
			return `M${x} ${y}q${round(random() * 15)} -3 ${round(random() * 30)} 0`;
		});
	return (
		<>
			<Texture width={w} height={h}>
				<Defs>
					<RadialGradient
						id={id}
						cx={forest ? "72%" : "35%"}
						cy="0%"
						rx="90%"
						ry="85%"
					>
						<Stop offset="0" stopColor={light} stopOpacity=".6" />
						<Stop
							offset=".44"
							stopColor={forest ? c.success : c.info}
							stopOpacity=".22"
						/>
						<Stop offset="1" stopColor={c.canvas} stopOpacity="0" />
					</RadialGradient>
				</Defs>
				<Rect width={w} height={h} fill={`url(#${id})`} />
			</Texture>
			{[0, 1].map((layer) => {
				const beam = id + layer;
				const movement = layer ? 1 : -1;
				const near = { ...shift(-w * 0.025 * movement, 0), opacity: 0.58 };
				return (
					<Plane
						key={layer}
						duration={(forest ? 19000 : 12500) + layer * 3200}
						frames={{
							from: near,
							"50%": { ...shift(w * 0.04 * movement, 0), opacity: 1 },
							to: near,
						}}
					>
						<Texture width={w} height={h}>
							<Defs>
								<LinearGradient id={beam} x1="0%" x2="0%" y1="0%" y2="100%">
									<Stop
										offset="0"
										stopColor={layer ? light : c.ink}
										stopOpacity=".58"
									/>
									<Stop
										offset=".6"
										stopColor={layer ? light : c.ink}
										stopOpacity=".15"
									/>
									<Stop offset="1" stopColor={light} stopOpacity="0" />
								</LinearGradient>
							</Defs>
							<Path d={fan(forest ? 6 : 10)} fill={`url(#${beam})`} />
							<Path
								d={path(
									Math.ceil((w * h) / 30000),
									() => `M${round(random() * w)} ${round(random() * h)}h.1`,
								)}
								stroke={c.ink}
								strokeLinecap="round"
								strokeWidth={2}
								opacity={0.27}
							/>
						</Texture>
					</Plane>
				);
			})}
			<Plane
				style={{ width: w * 1.15, height: crown, left: -w * 0.075 }}
				duration={forest ? 15400 : 9300}
				frames={{
					from: shift(-w * 0.018, 0),
					"50%": shift(w * 0.018, -2),
					to: shift(-w * 0.018, 0),
				}}
			>
				<Texture width={w * 1.15} height={crown}>
					{forest ? (
						<G>
							<Path d={foliage(120)} fill={c.success} opacity={0.42} />
							<Path d={foliage(90)} fill={c.sunken} opacity={0.8} />
							<Path
								d={`M0 ${crown * 0.9}Q${w * 0.14} ${crown * 0.19} ${w * 0.53} 0M${w * 1.15} ${crown * 0.96}Q${w} ${crown * 0.35} ${w * 0.92} 0`}
								stroke={c.sunken}
								fill="none"
								strokeWidth={4}
							/>
						</G>
					) : (
						<G fill="none">
							<Path
								d={crests()}
								stroke={c.info}
								opacity={0.5}
								strokeWidth={1.6}
							/>
							<Path d={crests()} stroke={c.ink} opacity={0.29} />
						</G>
					)}
				</Texture>
			</Plane>
		</>
	);
}
