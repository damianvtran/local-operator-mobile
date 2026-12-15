import { expect, it } from "vitest";
import { todoPhaseSchema } from "../schemas";

it("accepts legacy and explicitly active todos without coercing bad flags", () => {
	const item = { text: "Index", status: "pending", reason: "" };
	const phase = {
		name: "Todos",
		items: [item, { ...item, active: true }, { ...item, active: false }],
	};
	expect(todoPhaseSchema.parse(phase)).toEqual(phase);
	expect(
		todoPhaseSchema.safeParse({
			...phase,
			items: [{ ...item, active: "false" }],
		}).success,
	).toBe(false);
});
