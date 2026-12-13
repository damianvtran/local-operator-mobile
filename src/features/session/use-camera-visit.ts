import { useCallback, useLayoutEffect, useMemo, useRef } from "react";

/** The external camera backgrounds Android without blurring the route. Keep
 * that capture live, but never publish into a replacement editor — even after
 * navigating A → B → A on a retained screen. Compare committed visits, not
 * just IDs, and don't depend on AppState or the relay's streaming status. */
export function useCameraVisit(
	focused: boolean,
	owner: object | null | undefined,
	slot: string | null,
) {
	const visit = useMemo(
		() => ({ focused, owner, slot }),
		[focused, owner, slot],
	);
	const current = useRef<typeof visit | null>(null);
	useLayoutEffect(() => {
		current.current = visit.focused ? visit : null;
		return () => {
			current.current = null;
		};
	}, [visit]);
	return useCallback(() => current.current === visit, [visit]);
}
