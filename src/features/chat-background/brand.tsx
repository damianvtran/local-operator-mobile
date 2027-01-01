import {
	Defs,
	G,
	LinearGradient,
	Path,
	RadialGradient,
	Rect,
	Stop,
} from "react-native-svg";
import { type Frame, Plane, path, round, shift, Texture } from "./plane";

// Desktop's two asymmetric folds, with the paper glow baked into each
// plane. Batch alternate threads by weight rather than mounting 76 strokes.
function thread(i: number, lower: boolean) {
	const p = i / 38;
	return lower
		? `M-12 ${round(515 - 416 * p)} C177 ${round(482 - 473 * p)} 316 ${round(238 - 38 * p)} 475 ${round(199 - 19 * p)} S692 ${round(195 - 451 * p)} 918 ${round(-90 - 250 * p)}`
		: `M-12 ${round(515 - 420 * p)} C167 ${round(497 - 468 * p)} 241 ${round(155 + 63 * p)} 412 ${round(162 - 46 * p)} C594 ${round(170 - 161 * p)} 675 ${round(244 - 515 * p)} 918 ${round(-83 - 290 * p)}`;
}
export function Contours({
	colors: c,
	id,
	w,
	h,
	light,
}: Frame & { light: boolean }) {
	return (
		<>
			{[false, true].map((lower) => {
				const key = id + (lower ? "bottom" : "top");
				const start = lower ? c.warning : c.accent;
				const end = lower ? c.accent : c.warning;
				const pose = (x: number, y: number, s: number) => ({
					transform: [
						{ translateX: w * x },
						{ translateY: h * y },
						{ scale: s },
					],
				});
				const rest = pose(0, 0, 1);
				return (
					<Plane
						key={key}
						duration={24000}
						frames={{
							from: rest,
							"25%": pose(-0.02, 0.012, 1.06),
							"50%": pose(-0.025, -0.018, 1),
							"75%": pose(0.009, -0.013, 0.965),
							to: rest,
						}}
						delay={lower ? -8000 : 0}
					>
						<Texture width={w} height={h} viewBox="0 0 960 600">
							<Defs>
								<LinearGradient id={key} x1="0%" y1="0%" x2="100%" y2="0%">
									<Stop offset="0" stopColor={start} />
									<Stop offset=".36" stopColor={c.ink} stopOpacity=".68" />
									<Stop offset=".62" stopColor={lower ? end : start} />
									<Stop offset="1" stopColor={end} />
								</LinearGradient>
								<RadialGradient
									id={`${key}pool`}
									cx="14%"
									cy="11%"
									rx="55%"
									ry="80%"
								>
									<Stop offset="0" stopColor={start} />
									<Stop offset="1" stopColor={start} stopOpacity="0" />
								</RadialGradient>
							</Defs>
							<G
								transform={
									lower
										? "translate(1032 638) rotate(-2) scale(-.66 -.78)"
										: "translate(-32 -26) scale(.82 .6)"
								}
							>
								<Rect
									width={960}
									height={600}
									fill={`url(#${key}pool)`}
									opacity={light ? 0.12 : 0.22}
								/>
								{[0, 1, 2, 3].map((b) => (
									<Path
										key={b}
										d={path(38, (i) => (i % 4 === b ? thread(i, lower) : ""))}
										stroke={`url(#${key})`}
										strokeWidth={b === 1 ? 2.1 : 1.5}
										fill="none"
										opacity={(light ? 0.4 : 0.65) * (b === 1 ? 1 : 0.74)}
									/>
								))}
							</G>
						</Texture>
					</Plane>
				);
			})}
		</>
	);
}

export function Hexagons({ w, h, colors: c, id }: Frame) {
	const r = Math.max(23, w / 28, h / 42);
	const dy = r * Math.sqrt(3);
	const cols = Math.ceil(w / (1.5 * r)) + 1;
	const rows = Math.ceil(h / dy) + 1;
	const cells = path(cols * rows, (i) => {
		const col = i % cols;
		const x = col * 1.5 * r;
		const y = (Math.floor(i / cols) + (col % 2) / 2) * dy;
		return `M${round(x - r)} ${round(y)}l${round(r / 2)} ${round(-dy / 2)}h${round(r)}l${round(r / 2)} ${round(dy / 2)}`;
	});
	return (
		<>
			<Texture width={w} height={h}>
				<Defs>
					<LinearGradient id={id} x1="0%" y1="0%" x2="100%" y2="100%">
						<Stop offset="0" stopColor={c.accent} />
						<Stop offset=".5" stopColor={c.accent} stopOpacity=".4" />
						<Stop offset="1" stopColor={c.info} />
					</LinearGradient>
				</Defs>
				<Path d={cells} stroke={`url(#${id})`} fill="none" strokeWidth={1.2} />
			</Texture>
			{/* Walk the same alternating left and right vertices as the mesh. Only
             the small point of light moves, never a second full-screen grid. */}
			{[1, Math.max(2, cols - 3), Math.floor(cols / 2)].map((col, i) => {
				const steps = 2 * (rows + 2);
				const mark = `${id}pulse${i}`;
				const frames = Object.fromEntries(
					Array.from({ length: steps + 1 }, (_, j) => {
						const x = 1.5 * r * col + r * (j % 2 ? 0.5 : 1);
						const y = ((j + (col % 2) - 2) * dy) / 2;
						return [`${(100 * j) / steps}%`, shift(x - r, y - r)];
					}),
				);
				return (
					<Plane
						key={mark}
						frames={frames}
						style={{ width: 2 * r, height: 2 * r }}
						duration={9200 + i * 1200}
						delay={-2100 - i * 3900}
						linear
					>
						<Texture width={2 * r} height={2 * r}>
							<Defs>
								<RadialGradient id={mark} cx="50%" cy="50%" rx="50%" ry="50%">
									<Stop offset="0" stopColor={c.ink} />
									<Stop offset=".15" stopColor={c.accent} />
									<Stop offset="1" stopColor={c.accent} stopOpacity="0" />
								</RadialGradient>
							</Defs>
							<Rect width={2 * r} height={2 * r} fill={`url(#${mark})`} />
						</Texture>
					</Plane>
				);
			})}
		</>
	);
}
