import { lazy, Suspense, useState } from "react";
import { t } from "@/i18n";
import { CONTROL } from "@/ui/a11y";
import { Button } from "@/ui/components/button";

// The editor and system media picker aren't on the launch path.
const Editor = lazy(() => import("@/features/chat-background/editor"));
export function BackgroundRow() {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button
				testID={CONTROL.settingsChatBackgrounds}
				label={t("mobile.backdrops.title")}
				variant="outline"
				onPress={() => setOpen(true)}
			/>
			{open && (
				<Suspense fallback={null}>
					<Editor onClose={() => setOpen(false)} />
				</Suspense>
			)}
		</>
	);
}
