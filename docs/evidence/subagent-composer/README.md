# Subagent composer (mobile) — rendered evidence

Frames are real renderings of the Expo **web export** in headless Chrome, taken
by `tools/visual/capture.ts` against the mock relay pinned to `subagent-running`
(`pnpm audit:capture --relay … --scenario subagent-running --cells … --yes`),
at 100 % text scale. `before-*` frames are the base commit (`e575a759`), built
from `git archive` into an ignored directory; `after-*` are this branch. They
are NOT simulator frames, and the relay is the mock: the real relay from the
core worktree was exercised on the wire (see the PR) but with no live session
attached.

| frame | what it shows |
|---|---|
| `before-S6__populated__iphone-15__{light,dark}__100.png` | the child page as it was: read-only, no composer |
| `after-S6__populated__iphone-15__{light,dark}__100.png` | the same page with the parent's composer under the transcript ("Message this subagent", attach, settings, mic, stop, send) |
| `before-S5__subagents__tablet-landscape__light__100.png` | the tablet session before: one measure-capped column, a child opens as a push |
| `after-S5__subagent-split__tablet-landscape__{light,dark}__100.png` | the tablet session with a child open BESIDE it at half width, each pane with its own equal composer (`lo-subagent=job-run` hook, `S5/subagent-split`) |
| `after-S5__subagent-split__tablet-pro__light__100.png` | the same split on the 1024-pt portrait tablet |

Known and pre-existing, unchanged by this branch: the parent's queued-message
pill at the transcript's top edge clips under the status strip in the tablet
frames (identical in `before-S5__subagents…`).
