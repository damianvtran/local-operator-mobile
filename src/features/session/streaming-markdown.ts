import {
	type Block,
	type ImageBlockAdmission,
	parseMarkdown,
} from "@/features/session/markdown";

type Checkpoint = { offset: number; count: number };

export type MarkdownFrame = {
	text: string;
	imageBlocks: ImageBlockAdmission;
	blocks: Block[];
	starts: number[];
	checkpoint: Checkpoint | null;
};

export function parseMarkdownFrame(
	text: string,
	streaming: boolean,
	previous: MarkdownFrame | null,
	imageBlocks: ImageBlockAdmission = true,
): MarkdownFrame {
	// Function identity is the resolver generation: new row authority must not
	// reuse checkpoints whose image admission was decided by the previous resolver.
	if (previous?.text === text && previous.imageBlocks === imageBlocks)
		return previous;
	const reusable = previous?.imageBlocks === imageBlocks ? previous : null;
	const append = reusable !== null && text.startsWith(reusable.text);
	const stable = append ? reusable.checkpoint : null;
	const offset = stable?.offset ?? 0;
	const count = stable?.count ?? 0;
	let checkpoint = stable;
	const starts = stable && reusable ? reusable.starts.slice(0, count) : [];
	// The parser certifies the boundary, rather than the caller guessing at two
	// newlines (which may still be in a code fence). Any rewrite parses normally.
	const tail = parseMarkdown(
		text.slice(offset),
		streaming
			? (next, blocks) => {
					checkpoint = { offset: offset + next, count: count + blocks };
				}
			: undefined,
		(start) => starts.push(offset + start),
		undefined,
		imageBlocks,
	);
	return {
		text,
		imageBlocks,
		starts,
		checkpoint,
		blocks:
			stable && reusable ? [...reusable.blocks.slice(0, count), ...tail] : tail,
	};
}
