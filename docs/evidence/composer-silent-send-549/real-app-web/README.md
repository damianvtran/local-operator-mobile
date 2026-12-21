# Evidence: real app on web against the loopback mock relay (PR #550 / #549)

The REAL app (`expo export --platform web`: real composer, real outbox, real `fetch`) in installed headless Chrome (393x852 pt @3x, light), driven over CDP against `tools/mock-relay/relay.ts` (scenario `idle`) with a held `command-ack` barrier (`POST /__mock/barriers`). BEFORE = `origin/main` `4005f808`, AFTER = PR head `4bcd42a1`. Not a native build: no native keyboard, safe area or haptics (the simulator run is in `../native-simulator/`).

This run found a real defect in an earlier head (`63c667de`): the armed second message was never sent after the first send's ack, because the relay projects the first row at admission and its pending row was already withdrawn by then (5 of 5 runs). The fix is `4bcd42a1`; the AFTER column below is the re-run on that head: the queue sent the second message by itself, with no extra press.

| File | BEFORE | AFTER |
|---|---|---|
| `step1-held-empty-box.png` | first send held, empty box: "Your earlier message is still sending…" | no line |
| `step2-held-second-typed.png` | second typed: Send disabled, line shown | arrow enabled, no line |
| `step3-press-send-while-held.png` | nothing to press (disabled) | one press: armed arrow + "Will send when your earlier message is delivered." |
| `step5-both-delivered.png` | the second message went out after a MANUAL press once Send re-enabled | both rows delivered; the second was sent by the queue itself |

`evidence.md` is the relay's own record of every `/command` POST (command id, text, op, status, arrival and ack times): BEFORE 2 admissions (the second after a manual press); AFTER 2 admissions with distinct ids, the second starting after the first's ack, no overlap. Fabricated QA text only.

Limits: web build only; light theme; one scenario; one run per side in this table (the earlier head failed 5 of 5 runs, the fixed head was run once end-to-end here and passed); a bare `409 session not connected` for a live session cannot be produced by the mock without editing it, so the 409 path is covered by the real-loopback unit tests (`outbox.http.test.ts`) only.
