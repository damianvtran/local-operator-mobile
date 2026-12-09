import { View } from "react-native";
import { useTokenColor } from "@/ui/appearance";
import { cx } from "@/ui/variants";
import { SelectableLeafText, SelectableMessage } from "./selectable-message";
import { UserMessageClamp } from "./user-message-clamp";

// Desktop's send format is a leading run of blocks, joined by whitespace.
// Do not scan the body for markup: a prompt can discuss the format literally.
const REPLY_BLOCK = /^\s*<reply-to>([\s\S]*?)<\/reply-to>/;

export function splitReplyContext(text: string) {
	const quotes: { offset: number; text: string }[] = [];
	let body = text;
	for (;;) {
		const match = REPLY_BLOCK.exec(body);
		if (!match) break;
		// The wire has no quote ID. Its offset is unique even when the same
		// excerpt was quoted twice, and stable when this row is rendered again.
		quotes.push({ offset: text.length - body.length, text: match[1] ?? "" });
		body = body.slice(match[0].length);
	}
	return { body: quotes.length > 0 ? body.trim() : body, quotes };
}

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

export function ReplyContext({
	quotes,
	hasBody,
	open,
	onToggle,
}: {
	quotes: ReturnType<typeof splitReplyContext>["quotes"];
	hasBody: boolean;
	open?: ReplyQuoteOpen;
	onToggle?: (offset: number, open: boolean) => void;
}) {
	const sunken = useTokenColor("sunken");
	const textClass = "text-body-read text-ink-muted";
	return (
		<View
			className={cx(
				"gap-1 rounded-sm bg-sunken px-2 py-1.5",
				hasBody && "mb-1.5",
			)}
		>
			{quotes.map((quote) => (
				<View key={quote.offset} className="border-s-2 border-hairline ps-2">
					{/* Desktop offers the full excerpt on hover. On a phone the
					    existing measured clamp discloses it on tap or selection,
					    independently of the reply's own body and Show more state. */}
					<UserMessageClamp
						lines={1}
						fadeColor={sunken}
						expanded={isReplyQuoteOpen(open, quote.offset)}
						onToggle={onToggle && ((next) => onToggle(quote.offset, next))}
					>
						{(expand) => (
							<SelectableMessage
								text={quote.text}
								textClassName={textClass}
								onEnter={expand}
							>
								<SelectableLeafText className={textClass}>
									{quote.text}
								</SelectableLeafText>
							</SelectableMessage>
						)}
					</UserMessageClamp>
				</View>
			))}
		</View>
	);
}
