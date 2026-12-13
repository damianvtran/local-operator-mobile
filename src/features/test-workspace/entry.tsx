// Metro resolves entry.android.tsx only in the Android app. No web flag,
// deep link, distribution channel, account or device identity selects it.
export const useTestWorkspace = (_available: boolean) => ({
	entry: null,
	screen: null,
});
