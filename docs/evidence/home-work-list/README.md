# Home work list: rendered evidence (head after review round 1)

Web captures of the real app (`expo export --platform web`, `tools/visual/capture.ts`, headless Chrome, mock relay scenarios pinned with `--scenario`; route `/`).

- `many-light100-135-200-dark100.png`: scenario `many` (one waiting, two running, one recent). Light at 100 %, 135 %, 200 % (titles wrap to two lines, folder line dropped on running rows at 200 %, a 16 pt floor under the greeting), dark at 100 %.
- `idle-empty-refused-iphonese200.png`: `idle` (recent only), `empty` (brand-new: two Try rows), `billing-inactive` (the mock's refusal renders the generic "couldn't connect" recovery panel: no list behind it; the real phone-access-off panel is pinned by a unit test, the mock cannot render it), iPhone SE at 200 % (band scrolls).

No native simulator frame: see the PR description.

## Pinned conversation after it ends (PR #439)

- `pinned-ended-before-after-iphone15.png`: Home (route `/`) in an iPhone 15 web frame against the mock relay, with its one `ended` conversation pinned for this capture only. Left, BEFORE: origin/main `f801c426`; the pinned row drops off Home once it ends, leaving the empty greeting. Right, AFTER: the fix `e433ec88`; the row stays under Recent with its `ended` status and "All conversations" below it.

The frame shows a single row, so it says nothing about ordering. The follow-up `0b2604e5` (pinned rows lead Recent in the relay's order, ahead of newer unpinned rows) changes only multi-row ordering and leaves this one-row render unchanged; that ordering is covered by the model tests in `src/features/home/work-list.test.ts`, not by this frame.
