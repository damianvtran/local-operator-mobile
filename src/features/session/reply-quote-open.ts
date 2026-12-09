// Keep disclosure lookup independent of native rendering so the list can use it
// without loading the quote renderer when transcript rows are mocked.
export type ReplyQuoteOpen = {
	defaultOpen: boolean;
	overrides?: ReadonlyMap<number, boolean>;
};

export function isReplyQuoteOpen(
	state: ReplyQuoteOpen | undefined,
	offset: number,
) {
	return state?.overrides?.get(offset) ?? state?.defaultOpen ?? false;
}
