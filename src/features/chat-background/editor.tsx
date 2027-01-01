import { Check, Minus, Plus } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { activeLocale, t } from "@/i18n";
import { backgroundChoiceId, CONTROL, ROLE, SURFACE } from "@/ui/a11y";
import { useTheme } from "@/ui/appearance";
import { Button } from "@/ui/components/button";
import { IconButton } from "@/ui/components/icon-button";
import { Input } from "@/ui/components/input";
import { Segmented } from "@/ui/components/segmented";
import { Sheet } from "@/ui/components/sheet";
import { TOUCH_FLOOR } from "@/ui/layout";
import { themeEntry } from "@/ui/tokens.gen";
import { Surface } from "./background";
import {
	type Background,
	type Backgrounds,
	type Choice,
	canTile,
	DEFAULT,
	type Media,
	parseBackdropEffect,
	resolveBackground,
	SCENES,
	type Target,
} from "./model";
import { saveBackgrounds, useBackgrounds } from "./preferences";

const choices: Choice[] = [
	"theme",
	"none",
	...(Platform.OS === "web" ? [] : ["media" as const]),
	"custom",
	...SCENES,
];
function label(source: Choice) {
	switch (source) {
		case "outrun":
		case "tron":
		case "forest":
		case "ocean":
			return themeEntry(source, "dark").name;
		default:
			return t(`mobile.backdrops.${source}`);
	}
}
const initialRecipe = (background: Background) =>
	JSON.stringify({
		type: background.source === "stars" ? "stars" : "rain",
		speed: 1,
		density: 68,
		size: 16,
		...background.effect,
	});
function recipe(raw: string) {
	try {
		return parseBackdropEffect(JSON.parse(raw)) ?? undefined;
	} catch {
		return undefined;
	}
}
export default function Editor({ onClose }: { onClose: () => void }) {
	const saved = useBackgrounds();
	if (!saved) return null;
	return <Form saved={saved} onClose={onClose} />;
}
function Form({ saved, onClose }: { saved: Backgrounds; onClose: () => void }) {
	const { active } = useTheme();
	const [visible, setVisible] = useState(true);
	const [target, setTarget] = useState<Target>("newChat");
	const [both, setBoth] = useState(false);
	const [draft, setDraft] = useState(saved.newChat ?? DEFAULT);
	const [raw, setRaw] = useState(() => initialRecipe(draft));
	const [busy, setBusy] = useState(false);
	const [invalid, setInvalid] = useState(false);
	const [failed, setFailed] = useState(false);
	const staged = useRef<Media | null>(null);
	const alive = useRef(true);
	const release = useCallback(() => {
		const media = staged.current;
		staged.current = null;
		if (media)
			void import("./media").then((m) => m.discard(media)).catch(() => {});
	}, []);
	useEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
			release();
		};
	}, [release]);
	const mediaError = useCallback(() => setInvalid(true), []);
	const select = (value: Background) => {
		release();
		setInvalid(false);
		setFailed(false);
		setDraft(value);
		setRaw(initialRecipe(value));
	};
	const { visual, opacity } = resolveBackground(draft, target, active.id);
	const percent = new Intl.NumberFormat(activeLocale(), {
		style: "percent",
	}).format(opacity / 100);
	const custom = draft.source === "custom";
	const media = draft.source === "media";
	const pick = async () => {
		setBusy(true);
		try {
			const { pickMedia, discard } = await import("./media");
			const selected = await pickMedia(saved);
			if (!selected) return;
			if (!alive.current) {
				discard(selected);
				return;
			}
			staged.current = selected;
			setDraft({ ...draft, media: selected });
			setInvalid(false);
		} catch {
			setInvalid(true);
		} finally {
			setBusy(false);
		}
	};
	const apply = async () => {
		setBusy(true);
		const next = both
			? { newChat: draft, chat: draft }
			: { ...saved, [target]: draft };
		const pending = staged.current;
		staged.current = null;
		try {
			await saveBackgrounds(next);
			if (saved.chat?.media || saved.newChat?.media || pending)
				void import("./media").then((m) => m.sweep(next)).catch(() => {});
			setVisible(false);
		} catch {
			staged.current = pending;
			if (!alive.current) release();
			setFailed(true);
			setBusy(false);
		}
	};
	const step = (delta: number) =>
		setDraft({
			...draft,
			opacity: Math.min(100, Math.max(0, opacity + delta)),
		});
	return (
		<Sheet
			visible={visible}
			title={t("mobile.backdrops.title")}
			onClose={() => setVisible(false)}
			onHidden={onClose}
			closeDisabled={busy}
			returnFocusTestID={CONTROL.settingsChatBackgrounds}
			detent="full"
			testID={SURFACE.backgroundEditor}
			footer={
				<Button
					testID={CONTROL.backgroundApply}
					label={t("mobile.backdrops.apply")}
					onPress={() => void apply()}
					disabled={
						busy ||
						(custom && !draft.effect) ||
						(media && (!draft.media || invalid))
					}
				/>
			}
		>
			<View className="gap-3">
				<Segmented<Target>
					label={t("mobile.backdrops.target")}
					testID={CONTROL.backgroundTarget}
					options={[
						{
							value: "newChat",
							label: t("mobile.backdrops.new_chat"),
							testID: CONTROL.backgroundNew,
						},
						{
							value: "chat",
							label: t("mobile.backdrops.chat"),
							testID: CONTROL.backgroundActive,
						},
					]}
					value={target}
					disabled={busy}
					onChange={(next) => {
						if (target !== next) {
							setTarget(next);
							if (!both) select(saved[next] ?? DEFAULT);
						}
					}}
				/>
				<View
					className="overflow-hidden rounded-md bg-canvas"
					style={{ height: 144 }}
				>
					<Surface
						value={draft}
						target={target}
						preview
						paused={!visible}
						onError={mediaError}
					/>
				</View>
				{visual && (
					<View className="flex-row flex-wrap items-center justify-between gap-2">
						<Text className="shrink text-label text-ink">
							{t("mobile.backdrops.visibility")}
						</Text>
						<View className="flex-row items-center gap-2">
							<IconButton
								testID={CONTROL.backgroundLess}
								outlined
								accessibilityLabel={t("mobile.backdrops.less")}
								disabled={busy || opacity === 0}
								icon={(props) => <Minus {...props} />}
								onPress={() => step(-5)}
							/>
							<Text
								accessibilityRole={ROLE.adjustable}
								accessibilityLabel={t("mobile.backdrops.visibility")}
								aria-valuemin={0}
								aria-valuenow={opacity}
								aria-valuemax={100}
								aria-valuetext={percent}
								accessibilityValue={{
									min: 0,
									now: opacity,
									max: 100,
									text: percent,
								}}
								accessibilityActions={[
									{ name: "increment" },
									{ name: "decrement" },
								]}
								onAccessibilityAction={(e) =>
									step(e.nativeEvent.actionName === "increment" ? 5 : -5)
								}
								className="text-label text-ink"
							>
								{percent}
							</Text>
							<IconButton
								testID={CONTROL.backgroundMore}
								outlined
								accessibilityLabel={t("mobile.backdrops.more")}
								disabled={busy || opacity === 100}
								icon={(props) => <Plus {...props} />}
								onPress={() => step(5)}
							/>
						</View>
					</View>
				)}
				<Pressable
					accessibilityRole={ROLE.checkbox}
					aria-checked={both}
					accessibilityState={{ checked: both, disabled: busy }}
					disabled={busy}
					testID={CONTROL.backgroundBoth}
					className="flex-row items-center gap-2"
					style={{ minHeight: TOUCH_FLOOR }}
					onPress={() => setBoth(!both)}
				>
					<View className="h-6 w-6 items-center justify-center rounded-sm border border-border-control">
						{both && <Check size={18} color={active.colors.accent} />}
					</View>
					<Text className="shrink text-body-sm text-ink">
						{t("mobile.backdrops.both")}
					</Text>
				</Pressable>
				<Text className="text-label text-ink">
					{t("mobile.backdrops.source")}
				</Text>
				<View
					className="flex-row flex-wrap gap-2"
					accessibilityRole={ROLE.radiogroup}
					accessibilityLabel={t("mobile.backdrops.source")}
				>
					{choices.map((source) => {
						const selected = source === draft.source;
						return (
							<Pressable
								key={source}
								testID={backgroundChoiceId(source)}
								accessibilityRole={ROLE.radio}
								aria-checked={selected}
								accessibilityState={{ checked: selected, disabled: busy }}
								disabled={busy}
								style={{ minHeight: TOUCH_FLOOR, maxWidth: "100%" }}
								className={
									selected
										? "flex-row items-center gap-1 rounded-md border border-accent bg-accent-wash px-3 py-1"
										: "flex-row items-center rounded-md border border-border-control px-3 py-1"
								}
								onPress={() => {
									if (selected) return;
									if (source === "custom")
										select({
											source,
											effect: {
												type: draft.source === "stars" ? "stars" : "rain",
											},
										});
									else select({ source });
								}}
							>
								{selected && <Check size={16} color={active.colors.accent} />}
								<Text className="shrink text-body-sm text-ink">
									{label(source)}
								</Text>
							</Pressable>
						);
					})}
				</View>
				{custom && (
					<>
						<Input
							testID={CONTROL.backgroundSchema}
							maxLength={2048}
							mono
							direction="ltr"
							noAutofill
							autoCapitalize="none"
							disabled={busy}
							label={t("mobile.backdrops.schema")}
							value={raw}
							onChangeText={(text) => {
								setRaw(text);
								setDraft({ ...draft, effect: recipe(text) });
							}}
							invalid={!draft.effect}
						/>
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.backdrops.schema_hint")}
						</Text>
						{!draft.effect && (
							<Text
								accessibilityRole={ROLE.alert}
								className="text-body-sm text-danger"
							>
								{t("mobile.backdrops.invalid_schema")}
							</Text>
						)}
					</>
				)}
				{media && (
					<>
						<Button
							testID={CONTROL.backgroundPick}
							variant="outline"
							disabled={busy}
							label={t("mobile.backdrops.choose")}
							onPress={() => void pick()}
						/>
						<Text className="text-body-sm text-ink-muted">
							{t("mobile.backdrops.formats")}
						</Text>
						{draft.media && canTile(draft.media) && (
							<Pressable
								accessibilityRole={ROLE.checkbox}
								aria-checked={!!draft.media.tile}
								accessibilityState={{
									checked: !!draft.media.tile,
									disabled: busy,
								}}
								disabled={busy}
								testID={CONTROL.backgroundTile}
								className="flex-row items-center gap-2"
								style={{ minHeight: TOUCH_FLOOR }}
								onPress={() => {
									if (draft.media)
										setDraft({
											...draft,
											media: { ...draft.media, tile: !draft.media.tile },
										});
								}}
							>
								<View className="h-6 w-6 items-center justify-center rounded-sm border border-border-control">
									{draft.media.tile && (
										<Check size={18} color={active.colors.accent} />
									)}
								</View>
								<Text className="shrink text-body-sm text-ink">
									{t("mobile.backdrops.tile")}
								</Text>
							</Pressable>
						)}
						{invalid && (
							<Text
								accessibilityRole={ROLE.alert}
								className="text-body-sm text-danger"
							>
								{t("mobile.backdrops.invalid_file")}
							</Text>
						)}
					</>
				)}
				<Button
					testID={CONTROL.backgroundReset}
					label={t("mobile.backdrops.reset")}
					onPress={() => select(DEFAULT)}
					disabled={busy}
					variant="quiet"
				/>
				{failed && (
					<Text
						accessibilityRole={ROLE.alert}
						className="text-body-sm text-danger"
					>
						{t("mobile.backdrops.save_failed")}
					</Text>
				)}
			</View>
		</Sheet>
	);
}
