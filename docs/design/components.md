# Mobile components

Native conversation/navigation refinements are governed by
[native interaction guidelines](native-interaction-guidelines.md), including the
scoped white-disk identity exception. All other kit rules remain in force.

The primitive spec for the native Local Operator app: anatomy, sizes, states, and
where each one already exists in the shipped phone web client.

Read [`brand-kit.md`](./brand-kit.md) first — that is the *why*; this file is the
*what*, and it never restates a colour. Values live in
`design/tokens/tokens.json`; the utilities that expose them are generated into
`design/tokens/tailwind-preset.js`.

**A component names a ROLE, never a hue.** `bg-surface`, `text-ink-muted`,
`border-control` — the theme decides what those are. A hex in a component is a
defect.

## 0. The eight states, defined once

Every interactive primitive is specified against the same eight. Where a
component genuinely has no such state, this document says **n/a** and says why,
rather than inventing one.

| State | Definition | System-wide default |
|---|---|---|
| **rest** | Idle, pointer or finger elsewhere | The variant's base binding |
| **hover** | (desktop/hardware only) | A colour or border step. Never a transform |
| **pressed** | Touch down | A further colour step: `accent` → `accent-active`, `surface` → `elevated`. **Never a scale** |
| **focus-visible** | Keyboard focus (hardware keyboard, switch control) | The one focus ring (§ 1) |
| **disabled** | Present, not operable | A colour change, **never an opacity change** |
| **loading** | Operation in flight | Label persists, width pinned, `aria-busy`/`accessibilityState.busy` |
| **error** | The operation failed | Adjacent text, never colour alone |
| **selected** | One of a set, currently chosen | Tinted fill **plus** a non-colour mark |

Two of them are load-bearing on a phone:

- **Disabled changes colour, not opacity.** An opacity-faded control also fades
  its background, so the same button on `surface` and on `sunken` ends up two
  different colours and neither is the specified one.
- **Pressed is a colour step, not a scale.** A 0.97 scale on a phone is the
  single clearest tell of a web view wrapped in a shell. The press feedback is
  the colour alone, at `instant` (80 ms).

### 0.1 The three touch rules that apply to every component here

| Rule | Value | Why |
|---|---|---|
| Minimum hit area | **44pt iOS / 48dp Android** | `tokens.json § size.touchTarget`. The shipped client already uses `min-h-11` (44px) for every button and chip |
| A visually smaller control gets **slop**, not a smaller target | pad to 44 | A 12pt status dot may sit inside a 44pt hit area, and hit areas may never overlap |

**Slop is native-only, and that is why the box is the floor here.**
`react-native-web` implements `hitSlop` on the legacy `Touchable` and **not** on
`Pressable`, which is what this kit uses — so on the web build a control that reached
the floor only through slop had no slop at all. Measured: Button `sm` (32 pt visual)
was a 32 pt target in every web frame, and the audit's target-size checks saw it
correctly, because they can only see the box. The rule that follows: a control below
the floor gets **real box geometry** (padding, or a floor-height pressable with the
pill centred inside it), and slop is an extra only where a control genuinely cannot
afford the box on native.
| Any text field is set at **≥16pt** | `type.steps.body` = 16 | Below 16, iOS zooms the page on focus, which moves the layout under the reader's thumb |

---

## 1. The focus ring

One treatment for the whole app, defined once:

| Property | Value |
|---|---|
| Width | 2 (`tokens.json § focus.ring.width`) |
| Offset | 2 |
| Colour | `accent` |
| Shape | follows the control's own radius |
| Form-control exception | offset **1**, because a field's own 1px border sits where a 2px offset would put the ring, and the two strokes then read as two borders |
| Photographic-ground exception | the two-tone ring: inner `#fffefb` at 2, outer `#14110c` at 4 |

**On a phone this is rarely seen and it is not optional.** A hardware keyboard, a
switch control, and a remote all reach it, and the shipped client keeps it for
exactly that reason. The ring is `accent`, which clears the 3:1 non-text floor on
every ground in both themes — asserted by `contrast-contract.mjs`.

---

## 2. Button

The one action affordance. Anything that **navigates** is a link, not a button.

**Existing implementation:** `local_operator/mobile/web/src/components/ui/button.tsx`
— variants `primary | outline | quiet | danger`, `min-h-11`, `rounded-md`, `px-4`,
`text-body-sm`, one `transition-colors` at `duration-fast`.

### Anatomy

| Slot | Binding |
|---|---|
| Root | inline-flex, centred both axes, `flex-shrink: 0`, never wraps |
| Corner | `radius.sm` (6) at every size |
| Border | 1px solid, `transparent` when the variant has none, so a variant switch never changes the box size |
| Leading icon | `size.controls.*.icon`, `pointer-events: none`, `flex-shrink: 0` |
| Label | `label` step (`meta` at `sm`) |
| Gap | 8 (`md`), 6 (`sm`), 10 (`lg`) |

### Sizes

| Size | Height | Padding X | Icon | Type | Use |
|---|---|---|---|---|---|
| `sm` | 32 visual / **44 hit** | 12 | 14 | `meta` | Dense chrome only |
| `md` | 44 | 16 | 16 | `label` | Default |
| `lg` | 50 | 24 | 18 | `label` | One per screen: the pending card's Approve |
| `icon` | 44 square | 0 | 20 | — | Standard icon-only control |
| `fab` | 56 square | 0 | 24 | — | The composer's send (§ 12) |

**Fill.** `fill` lets a button take the height its container gives it: the
target and the visible box grow into it instead of keeping the size's own
height. Use it only where a button must match a neighbour whose height follows
the reader's type — the Past screen's Search beside its field, whose caller sizes
the container to the measured field so the pair match at 100 % and 200 %; and
the ask footer's Send and Decline side by side, which stay one height when only
one label wraps. It never shrinks a button below its size or the touch floor.

### Variants and their states

| Variant | rest | pressed | disabled |
|---|---|---|---|
| `primary` | fill `accent`, ink `on-accent`, no border | fill `accent-active` | fill `sunken`, ink `ink-disabled` |
| `outline` | fill `surface`, ink `ink`, border `border-control` | fill `elevated` | ink `ink-disabled`, border `hairline` |
| `quiet` | transparent, ink `ink-muted`, no border | ink `ink`, fill `elevated` | ink `ink-disabled` |
| `danger` | fill `danger-wash`, ink `danger`, border `danger-border` | same fill, heavier border | ink `ink-disabled` |

**`on-accent` is near-black in dark, not white.** White on the dark `accent`
measures **2.16:1** — the one hard prohibition in the system, asserted as a
negative by the contract. This is the most common contrast bug in green palettes
and the reason the pair is pinned.

### Hierarchy

- **At most one `primary` per screen.** On a phone that usually means one in the
  whole viewport.
- Where two actions are both plausible, the reversible one is `primary`.
- **`error` is not a button state:** the failure is surfaced in an adjacent alert
  (§ 15) and the button returns to rest, because a reader needs to know *what*
  failed and a red button cannot say it.

---

## 3. IconButton

Same box as Button `icon` (44×44), transparent fill, `ink-muted` ink,
`border-control` border only where the icon does not carry the affordance alone.

**Existing implementation:** the back button and the image-attach button in
`components/composer.tsx` / `screens/session-view.tsx` (`min-h-8 min-w-8` for the
back affordance, which relies on its position for the target and is the one place
the 44 floor is met by slop rather than by the box).

Rules that are easy to get wrong:

- **The icon never receives the pointer.** A press that lands on the glyph must
  resolve to the button.
- **One stroke weight (lucide's default 2), never restated.** Five weights had
  accumulated in the desktop app's tree before the same rule was written down.
- **Sizes: 12 / 14 / 16 / 20 / 24.** 12 is the floor; under it, stop shrinking
  the glyph and increase the contrast instead (weight is stroke × contrast).
- **No icon-only control without an accessible name.** `aria-label` on the
  control, never a `<title>` inside the SVG.

---

## 4. Input and Textarea

**Existing implementation:** the composer's field in `components/composer.tsx`
(`fieldClasses(...)` — `text-body` = 16pt — with auto-grow to six lines then
scroll). Inside the composer it renders the `integrated` variant: transparent
fill, `borderWidth: 0` and no horizontal padding of its own, because the shell
around it paints the surface and its edge (§ 12).

### Anatomy and sizes

| Slot | Binding |
|---|---|
| Height | `min-height` 44 (single-line); the textarea grows |
| Padding X | 12 from `fieldClasses`; **0 on the integrated field**, whose 12 pt inset is the shell's (§ 12) |
| Corner | `radius.sm` (6) from `fieldClasses` (`variants.ts:285-286`) on both variants — carried, and *unpainted* inside the composer, where the fill is transparent and the border is zero-width. The composer's own corner is the shell's morph (§ 12), not `radius.frame` |
| Fill | `surface` standalone; `elevated` as the composer's field, which the `integrated` variant overrides to `transparent` — the shell owns the surface |
| Border | `border-control` standalone (structural: it is the field's only boundary on a plain ground); zero-width when integrated, where the shell's `border-control` edge is the boundary (§ 12) |
| Type | **`body` = 16pt, always.** See § 0.1. A single-line `Input` on iOS takes `body` without its line height: iOS adds the extra line height above the glyphs, which sat the text and placeholder low (`inputFieldClasses`, issue #428) |
| Placeholder | `ink-muted`; a placeholder is never the only label |
| Caret | `accent` |

### States

| State | Binding |
|---|---|
| rest | fill `surface`, border `border-control` standalone; the integrated field paints neither — the shell's fill and edge are the boundary (§ 12) |
| focus-visible | the ring at offset **1** |
| disabled | fill `sunken`, ink `ink-disabled`, border `hairline` |
| invalid | border `danger`, plus an adjacent message in `body-sm` |
| loading | n/a for a field; the *action* it feeds shows loading |

### Textarea specifics

- **Auto-grow to six lines, then scroll** — `MAX_TEXTAREA_PX = 6 * 22` in the
  shipped client. A field that grows without bound pushes the transcript off the
  top of the screen.
- `enterKeyHint="send"` on the keyboard; Enter sends on a hardware keyboard and
  Shift+Enter inserts a newline. On a touch keyboard the send button sends —
  never Enter alone, because there is no way to type a newline otherwise.
- **Secret input:** an ask carrying a credential renders as a masked field, and
  the value is never echoed into a log or a snapshot (see the ask card, § 14).

---

## 5. Card

An in-flow block: a session card, a tool-card, the about panel.

| Property | Value |
|---|---|
| Fill | `surface` |
| Border | 1px `hairline` (decorative: the card sits on `canvas` and the 2.5–5 L\* ground step is what separates it; the hairline just sharpens the edge) |
| Corner | `radius.md` (10) |
| Padding | 12 inside a list, 16 standalone |
| Elevation | **none.** In-flow content is never lifted by a shadow |

**Elevation is a background step, never a shadow.** There are exactly two shadows
in the system and both belong to objects that leave the flow (sheet, dialog).
A card that needs to stand out takes `elevated`, not a shadow.

**Where a fill step cannot carry the edge, the edge is a pixel.** The ground step
separates a card only while the two fills read as a boundary; on the near-white
pairs of the kit they do not. The composer's shell is the measured case:
`elevated` over `canvas` runs **1.1244–1.2799:1 across all 59 themes**
(solarizedLight 1.1473, cyberpunk 1.1244, localOperatorDark 1.2051) — a shade,
not an edge, and a card delimited by one reads as unframed. Its boundary is drawn
in `border-control`, the token for a field's only boundary on a plain ground,
which measures **3.132–5.924:1 against `canvas` and 3.380–5.665:1 against
`elevated`, 0 of 59 themes under 3:1 in either direction**. Three rules hold it:
one edge in every theme and every state, never a threshold gated on a measured
ratio (it would flip mid-session when the theme changes); never a shadow, per the
paragraph above; and never a stronger fill, which would move every other
`elevated` user. How that pixel is added without moving the box is § 12.

---

## 6. Badge and Chip

Two different things that look similar, and the difference is functional.

| | Badge | Chip |
|---|---|---|
| Interactive | **no** | **yes** — it opens a sheet |
| Existing | — | `components/ui/chip.tsx` |
| Fill | the semantic wash or `accent-muted` | `surface` (rest), `accent-muted` (selected) |
| Border | the semantic border | `border-control` / `accent-border` |
| Ink | the semantic ink, or `accent-active`(L)/`accent-hover`(D) on `accent-muted` | `ink-muted`, `accent-active`/`accent-hover` when selected |
| Corner | `radius.sm` (6) | `radius.sm` (6) |
| Height | 20–22 | **44 hit area**, `min-h-11` |
| Type | `meta` | `mono-sm` — a chip carries a machine word (model, effort) |

**A badge is never interactive.** Making one a control makes its
border-vs-own-fill pair a 3:1 requirement, which is a violation the contract
documents; a static badge is exempt because a reader resolves the badge against
the *page*, not against its own fill.

**A chip's grounds are `canvas`, `surface` and `elevated` — not the row states.**
On a selected row, the dark selected chip's fill measures 1.06 against the row and
its border 2.88, so it has no resolvable edge; a chip lives in a header or a
sheet, and the row state belongs to the row.

---

## 7. ListRow — the session row

**Existing implementation:** `SessionCard` in
`local_operator/mobile/web/src/screens/session-list.tsx`.

### Anatomy, left to right

| Slot | Width | Binding |
|---|---|---|
| **Indicator slot** | 12, `flex: none` | **One reserved slot for every state.** See below |
| Title | `flex: 1`, `truncate` | `body-sm` + `font-medium`; `shimmer` while streaming |
| Attention word | `shrink-0` | `meta` in `danger` — the word `approval` or `question` |
| Unread mark | `shrink-0` | `meta` in `accent`: `new` |
| Subagent count | `shrink-0`, `mono-sm` `ink-dim` | `2 agents` |
| Todo count | `shrink-0`, `mono-sm` `ink-dim` | `3 todos` |
| Second line | — | `cwd` (`mono-sm` `ink-dim`, home-shortened) and the model label, right-aligned |
| Row | min-height 56 (two-line 64), padding 16/10 | The whole row is the control |

### The reserved slot, and the ladder inside it

Every state occupies the **same 12×12 box**, so every title starts at the same x
forever. Indicators change colour, never geometry.

A section header in the list starts on the **title column**, not at the row
gutter: the indicator hangs in the gutter beside the title, so a section where no
row carries a mark still lines its titles up under its heading
(`sectionHeaderIndentPt`).

The ladder, first match wins:

1. **A pending decision** — a 6px `danger` dot, pulsing (`lo-pulse`). This is the
   only motion in the system reserved for danger.
2. **Streaming** — a 12px spinner.
3. **Unread** — a 6px `accent` dot.
4. Otherwise — an empty 12px box.

**The ladder is the whole design.** An approval gate runs *inside* a turn, so the
loudest state in the list (a question waiting on the reader) arrives carrying both
`pending` and `streaming` at once. Testing `streaming` first replaces the danger
pulse with a neutral spinner on exactly the row that most needs attention. The
shimmer still says "working" on that row, which is enough, and costs no geometry.

### States

| State | Binding |
|---|---|
| rest | transparent fill, `canvas` ground |
| pressed | fill `row-hover` |
| selected (the open session) | fill `row-selected` **plus** the accent title/label, never colour alone |
| streaming | title in `shimmer` + spinner in the slot |
| needs attention | danger dot + the word; **never colour alone** |
| unread | `new` mark + accent dot |
| disabled | n/a — a row is always openable |

### Do not

- Do not add a second mark for "working" on a row that already shows the danger
  dot; the slot's alignment is what the layout is built on.
- Do not let a row's counts truncate; the **title** yields. The client learned
  this the hard way: with a long MCP tool name pinned `shrink-0`, the deficit
  landed on the elapsed clock, and `59m 59s` rendered as `59m` — a shorter string
  that is itself a valid duration, so nothing looked wrong.

---

## 8. Sheet (bottom sheet)

**Existing implementation:** `components/ui/sheet.tsx` — used by the run-settings
sheet (the effort rungs and the model list), the folder sheet, the slash sheet,
and the subagent detail.

**Bottom-anchored, not centred.** A centred dialog on a phone is under neither
thumb.

| Property | Value |
|---|---|
| Fill | `elevated` |
| Corner | `radius.lg` (14) top corners |
| Shadow | `elevation.overlay` — the one shadow for objects that leave the flow |
| Scrim | `scrim` token (never a hardcoded black alpha) |
| Entrance | rise from the bottom edge, `duration.slow` (240 ms), `ease-out-expo` |
| Scrim entrance | fade, `duration.fast` (120 ms) |
| Dismiss | tap the scrim, `Escape`, or the Close control |

### Detents (proposed)

| Detent | Height | Use |
|---|---|---|
| `content` | fit content, capped at 60% of the **column** | A picker with a few rows |
| `half` | 50% | The model list |
| `full` | 92%, leaving the status bar and a grab strip | The subagent drill-in |

**The cap is a fraction of the scroll COLUMN, not of the viewport.** The two are
the same number until a keyboard opens, which is precisely when the mistake bites:
the shipped client measured a `60dvh` card putting its own send button under the
column's clipped foot at 360×780.

### Rules

- **The covered application is `inert` and `aria-hidden`.** `aria-modal` alone
  does not remove it from keyboard or screen-reader navigation.
- **Focus: on open, focus the sheet's first control; on close, return focus to the
  opener.** The client stores the opener before moving focus.
- **A control that answers the sheet may not scroll out of reach** — see the
  three-region rule in § 13.
- **A sheet has no drag gesture BY DEFAULT.** A drag handle with no drag is worse
  than no handle, so the plain `Sheet` — every sheet that does not ask otherwise —
  keeps no handle and no drag.
- **The one exception: a sheet may opt into `resizable`.** Then the grab bar has
  a drag, and it RESIZES between two heights — Medium (the `content` detent's
  fraction, hugging shorter content) and Large (the `full` detent's) — never a
  dismissal. Past either end the surface resists (0.35, at most 48 pt) and
  springs back, because a downward fling must not close a sheet holding a typed
  answer. The body's height is what moves; the pinned footer never does, so the
  verbs cannot slide off the edge. A tap on the bar toggles the two sizes, and
  the bar is an adjustable control ("Resize panel", value Medium/Large, the one
  action available at the current size) so the same choice is reachable without
  a drag. The size is remembered in memory for the app run, never on disk. With
  the keyboard up a header drag puts the keyboard away instead of resizing, and
  the body fills the space between the safe top and the keyboard.

  The ask sheet opts in (`AsksSheet`); every other sheet keeps the plain rule
  above, and its tree is unchanged apart from one layout-neutral wrapper.

---

## 9. Dialog and Alert

**Dialog** = a sheet's centred sibling, and on a phone it is the exception rather
than the rule: use it only for a destructive confirmation that must be answered
before anything else, where a bottom sheet's swipability undercuts the weight.
`radius.lg`, `elevated`, `overlay` shadow, scrim, focus trapped.

**Alert** (inline) = a block of text with a semantic border and wash, **never a
dialog**. Three severities, and every one of them carries a **word or a glyph**
besides the colour:

| Severity | Fill | Border | Ink | Glyph | Existing |
|---|---|---|---|---|---|
| error | `danger-wash` | `danger-border` | `ink` (+ `danger` for the word) | `✗` | `NoticeRow` in `components/transcript.tsx` |
| warning | `warning-wash` | `warning-border` | `ink` | `!` | same |
| info | `info-wash` | `info-border` | `ink` | `·` | same |
| success | `success-wash` | `success-border` | `ink` | `✓` | the "N passed" result banner |

In dark, the semantic borders clear 3:1 on `elevated` (3.14–3.16, measured), so an
alert is legal on any ground here — which is *not* true of the site's kit, whose
own borders measured 2.9 there. That difference is asserted in the contract.

**A receipt alert has a lifetime; a failure does not.** An inline alert that
reports something already done — the notifications dismiss receipt
(`DismissReceipt`, issue #426) — clears itself once it is settled, so it does
not sit on the screen until the reader leaves:

| Receipt | Stays for |
|---|---|
| Complete, with Undo | 8 s — long enough to read the sentence and reach Undo |
| Complete, no action ("Restored", "Nothing to dismiss") | 4 s |
| Partial, failed, or still counting | until something replaces it |

The clock starts when the receipt appears and is not restarted by a re-render
or a refetch; a new receipt (for example, the Undo's own) starts a new one.
While VoiceOver or TalkBack is on, no receipt times out: the reader's focus may
be on the sentence or on Undo.

---

## 10. Toast

Transient confirmation for something that already happened and has no place else
to appear: "Copied", "Screenshot saved", "Approval sent".

| Property | Value |
|---|---|
| Placement | above the composer, inside the safe area and clear of the keyboard |
| Fill | `elevated` |
| Border | `hairline` |
| Ink | `ink`; the leading glyph takes the semantic role |
| Duration | `1.5 × duration.beat` = ~1050 ms at minimum; long enough for one short line to be read |
| Exit | fade at `duration.fast`; never a slide that could be mistaken for a sheet |
| Count | **one at a time.** A second replaces the first; a queue on a phone is a stack of things nobody reads |
| Under reduced motion | appears and stays for the same time, then disappears without a fade |

**Never a toast for a failure.** A failure the reader must act on is an alert
(§ 9) or the pending card (§ 13). A toast that disappears cannot carry an action.
A receipt that carries Undo is therefore an inline alert, not a toast; its
longer, screen-reader-aware lifetime is in § 9.

---

## 11. Tabs and Segmented

| Property | Tabs | Segmented |
|---|---|---|
| Job | Switch *views* (Sessions / Past) | Choose *one value* (the effort rung) |
| Track | `sunken` | `sunken` |
| Selected item | `surface` fill + `accent` label + **a heavier label weight** | `accent-muted` fill + `accent-active`/`accent-hover` label |
| Corner | `radius.sm` | `radius.sm`, track `radius.sm` |
| Height | 44 | 36 visual / 44 hit |
| Width | — | Equal shares when every label fits one; otherwise each option is as wide as its label and the track wraps (large text, long translations). Measured, never assumed (`src/ui/segment-fit.ts`) |
| Motion | the indicator moves at `duration.base` (180 ms) — the shortest duration in which a *position* change reads as movement rather than a jump | none |

**Selection is never colour alone:** the selected tab carries the heavier weight
as well, because an accent tint at 1.0x luminance ratio is not a difference a
low-vision reader can see.

---

## 12. The composer

**Existing implementation:** `components/composer.tsx` — the most complicated
primitive in the app, and the one that carries the most information.

```
┌──────────────────────────────────────────────────────────┐
│  [ attachments strip, when present ]                     │
│  ┌────────────────────────────────────┐  ⬤  ⬤           │
│  │ Message…                           │  stop  send       │
│  └────────────────────────────────────┘                  │
│  2 queued                         [folder] [model] ⋯     │
└──────────────────────────────────────────────────────────┘
```

| Slot | Binding |
|---|---|
| Shell | `elevated` fill, 1px `border-control` edge, corner on the morph (below); **not** `surface`, **not** a shadow. On iOS 26 with Reduce Transparency off the fill is Liquid Glass instead (below) |
| Shell geometry | at rest **4 + 48 + 4 = 56**, a stadium (R28), on every platform; open **12 + h + 4 + h + 8** on the platform floor `h` (112 on iOS, 120 on the 48 floor), R24 |
| Field | the `integrated` variant of the textarea (`textarea.tsx:330-336`): transparent fill, `borderWidth: 0`, no horizontal padding of its own. Its radius comes from `fieldClasses` (`rounded-sm`, `variants.ts:285-286`) and is merely unpainted, because a transparent fill with no border has no edge to paint it — the shell owns the outer surface and its corner; **16pt text** |
| Send / steer | 44 circle, `accent` fill, `on-accent` glyph `↑`, `fab` is 56 where it stands alone |
| Stop | 44 circle, transparent fill, `danger-border`, `danger` `■` at 13pt |
| Queued count | `mono-sm` `ink-dim`, left; the count is the only thing on that line that changes |
| Folder control | `IconButton` (folder glyph, 20), opens the folder sheet: the full path, then the choices while the folder can change; read-only once the conversation has started |
| Run-settings control | `IconButton` (sliders glyph, 20), opens ONE sheet: current values, the effort rungs, then the model list |
| Attachments | 64 thumbs with a remove control; each image capped at **1568 px** on its long edge before upload |
| Slash sheet | the same sheet in § 8, filtered as the draft starts with `/` |
| Non-default mark | a 6 pt `accent` dot at the glyph's top-end corner when the reader chose a value that differs from the computer's default (§ 7's dot), also spoken |

### The folder and run-settings controls (issue #325)

The folder and the model used to be text chips. On iOS they were cut to `loc`
and `Claude` with no ellipsis, and More could leave the row while Stop was up:
React Native 0.86's vendored Yoga freezes a min-floored shrinker in its first
pass and still charges the next one against the original free space
([yoga#2006](https://github.com/facebook/yoga/issues/2006)), and the two chips
were two such shrinkers. Both are now icon controls — rigid touch-floor squares
— so nothing in the controls zone shrinks.

- **Spoken names carry the values.** The folder control says its folder's own
  name and where it comes from (`Folder, app, chosen for this conversation`);
  the run-settings control says the model's and the effort's own spoken names
  (`Model, Opus 5, Effort, High`). The full path is the folder sheet's header.
- **Which controls fit is a plan, not a shrink.** `composerControlsPlan` reads
  the zone's measured width (it is `flex-1` between fixed siblings, so it cannot
  feed itself). The queued sentence goes first, then the folder, then run
  settings. A control that leaves the row becomes a row in More, so More takes
  the trailing slot whenever anything is displaced. Otherwise More shows only
  when it has rows of its own (usage, cost, queue, questions): an empty More
  opened nothing.
- **The non-default mark is a shape.** `IconButton`'s `active` fill
  (`row-selected`) has no visible edge on the composer's `elevated` shell
  (about 1.05:1 in dark), so the mark is the list row's 6 pt `accent` dot. The
  meaning is also spoken. The dot is centred on the glyph's top-end corner
  (`customMarkInset`). `IconButton` draws its 44 pt visual box at the top-start of
  the touch-floor pressable, so the dot's top inset is 9 on every floor and its
  trailing inset is 9 on 44 pt and 13 on 48 dp.
- **The run-settings sheet leads with effort.** It opens on the current values
  (`Opus 5 · High`), then the effort rungs as one compact wrapping group, then
  the model list. A compact rung is capped at the line and wraps its label and
  badge inside itself. A pick never adds a badge, so the rungs do not move under
  the thumb; "Chosen for this conversation" is said once, under the heading. A real catalogue's model list is more than a screen tall, so
  effort below it was out of reach when the sheet opened. A pick commits and the
  sheet stays open; a refused change shows as an error alert at the top of the
  sheet, and the check mark keeps following the value the relay applied. A value
  that cannot change, such as an ended session's recorded effort, is shown
  read-only with its reason.

### The shell's edge, and why it is a child

There is no nested bordered field: the field inside the shell is transparent and
borderless on purpose, and the shell is the one surface the reader sees. That
surface cannot be delimited by its fill — `elevated` over `canvas` is
**1.1244–1.2799:1** in all 59 themes (§ 5), so the boundary is a 1px
`border-control` edge (3.132–5.924:1 against `canvas`).

It is drawn as a **ring, not as the shell's own border**: an absolutely positioned
child of the shell, inset on all four sides (`top`/`bottom`, and the logical
`start`/`end` — never a physical `left`/`right`), `borderWidth: 1`, `pointerEvents="none"`,
and the radius read from the same function as the shell's (`composerShellRadius`, so
both corners travel together and a second edge never shows).

The shell's own `borderWidth` is not an option, and what rules it out is the
interior, not the radius. The shell's height is a border box, so a 1 px border
takes 1 pt off each edge of the content box and the field inside is squeezed from
44 to 42 — under the touch floor. Both ends of the morph move with it: 54
collapsed and 110 expanded instead of 56/112 (the figures measured before H5,
when the resting pill was 6 + 44 + 6). That is
*not* what the pins would see, and the radii do not follow it down.
`composerPaintedHeight` is arithmetic on the same constants a border never
touches, so the 56/112 assertions stay green with a border on the box; and
`baseHeight` is `Math.max(seededBase, measured)`, where `seededBase` comes from
that same helper — a measured 54 loses to the seeded 56, so the resting pill
stays R28 rather than falling to R27. What a border really costs is the
interior: the 44 pt field paints 42, and the painted pill stops describing the box
that holds the content — every measured seed lands 2 pt short of the end it names,
and above the floor `overflow: hidden` clips the difference. Nothing in the suite
renders a box, so the guarantee is the construction, not a pin: an absolute child
contributes nothing to layout, so the heights, radii, the 12 pt side inset, the
gap above the shell, the 4 pt row seam, the field's own box and every hit target
are unchanged, and the text keeps its 12 pt inset rather than becoming 13.

`pointerEvents="none"` is required, not stylistic: an earlier absolutely positioned
layer across this band swallowed every tap on the field (round 4, U1/U2/U3), so the
ring must never be a hit target. It paints last, above the content it bounds.

### The resting padding is one scale step (H5)

The resting pill was 6 + 44 + 6. 6 pt is off the 4 pt `space.scale`, and the web
audit's U-42 failed ~612 rows per device on that padding alone. Of the on-scale
splits that keep the 56 pt pill, **4 + 48 + 4** is the only one whose control row
stays at or above the touch floor (8 + 40 + 8 puts attach and send in a 40 pt row,
under both platform floors), and growing the pill to 8 + 44 + 8 = 60 would grow
the dock on every screen for a spacing rule. So the resting row is
`COMPOSER_REST_ROW` = 48 on every platform and the padding is `COMPOSER_REST_PAD`
= 4 (`composer-presentation.ts`). The resting row is **cross-axis centred**
(`composerFieldRowAlign`; the open card's field row stays bottom-aligned so a
multi-line draft grows upward), so on iOS the 44 pt discs sit centred in the 48 pt
row and disc-to-shell is 4 + 2 = 6 pt on both edges (`composerRestInsets`); on the 48 floor
the pill drops from 60 to 56. The open card was already on-scale and is unchanged.

### Scroll compaction (phone portrait)

While the reader scrolls the transcript the dock yields its second row: the card
(112) becomes the bare pill (56) and back, so more transcript shows. Design spec
2026-11-23; the card stays the rest shape, and every number below is a **design
value, not a measurement** (`composer-compaction.ts`; tune from TestFlight).

| Rule | Binding |
|---|---|
| Shrinks | a **reader's** drag that nets ≥ 24 pt from where it began (either direction), or a release at ≥ 1000 pt/s (a fling **toward** the tail from inside the 16 pt band does not count; one away from it does), with nothing pinning. A transcript that fits its viewport has nothing to scroll, so a bounce on it never shrinks. Momentum alone, and every scroll the app makes (tail pin, history load, reveal, `snapToTail`), never flips it |
| Grows | a tap on the pill field (focus), settling within 16 pt of the tail for 150 ms (finger up, no glide) **after the reader came back to it**: either their last finger run moved ≥ 6 pt toward the tail (`TOWARD_TAIL_MIN_PT`, overscroll counted; a reversal over `TOWARD_RESET_PT` (2 pt) or a new touch resets the run, and a smaller reversal costs it only what it moved), or they travelled ≥ 24 pt away and back, judged in the card's frame so the dock's own resize cannot satisfy it. A nudge up and idle stays a pill (the reader is reading); a drag up and back down returns the card. 6 pt, like every number here, is a design value to tune on TestFlight (in the UX review's traces 12 and 8 left some returning drags a pill). Jump-to-latest, a send, or a pin appearing. Scroll-driven flips are held 300 ms apart; the reader's own intent beats the hold |
| Pins (always the card) | an image attachment; dictation recording / transcribing / failed or any dictation row; an error, notice or retained message; the `$` skill tray; the `/` slash sheet; field focus or a visible keyboard |
| Not pins | a typed draft of any length (whitespace included) and Stop. The pill shows the draft's **first line** (the field is clipped to exactly one line, caret held at the start while the pill stands, text never altered, ✕ clear and the model/effort row return with the card). A muted **…** (`ink-dim`, ≥ 3:1 on the pill fill in both themes, `aria-hidden`, takes no taps) sits at the right end of the field when text follows a line break; it is **newline only**, because a one-line wrap cannot be measured on native, and a wrong cue is worse than none. A whitespace-only draft shows the resting placeholder over the field (value untouched); Send stays beside it whenever there is something in the draft (a whitespace-only draft has none), at every text size; Stop keeps its `danger-wash` disc |
| Pill row | attach 44 · field · mic 44 · action 44 (Send only with a non-blank draft, Stop only while a turn runs), all ≥ the platform touch floor; a transparent catcher over the one-line field keeps the tap target the row's full height (a tap focuses the field with the caret at the end of the draft). A take that starts from the pill opens a card with no dead Send (a whitespace-only draft counts as none), so the mic/✓ stays under the finger. One mounted `Textarea` across card and pill |
| Shape | the existing pill path: 56 (`ceil(24 × scale + 24)` at large text, painted from the row `composerPillRow` sizes), R height/2, side margin **16** against the card's 12 (animated as `marginLeft`/`marginRight`: the `marginHorizontal` shorthand never reached the DOM on web), all three off the one `progress` value over 220 ms, `cubic-bezier(0.2, 0, 0, 1)`; instant under Reduce Motion |
| Off | a screen reader running (`useScreenReaderEnabled`), tablet / split layouts, short landscape (already a pill; unchanged), and Home (no signal passed) |

The signal is a plain object the session screen owns (`createComposerCompaction`):
the list reports the reader's gestures into it and the Composer subscribes to its
one boolean, so a scroll never re-renders the screen. **Web never shrinks from
scrolling** (react-native-web emits only `onScroll`); `initialShrunk` is the seam
that renders the shrunk state for frames. On web the screen-reader gate is **off**
(`screenReaderSignalUsable`): react-native-web answers `isScreenReaderEnabled()`
with a constant `true`, which would switch the compaction off for every web
visitor, and the web has neither a reliable signal nor a reader drag that could
shrink the dock, so the seam renders the pill there.

### Keyboard follows the finger (phone)

Dragging the transcript down while the keyboard is up pulls the keyboard with the
finger and the composer rides its top edge, as in ChatGPT for iOS. The numbers are
the library's own frames (`react-native-keyboard-controller` 1.21.9); nothing here
is a tuned value. **What is proven and what is not is stated per row.**

| Rule | Binding |
|---|---|
| Ride | the dock's painted bottom is `8 + max(keyboard overlap, resting inset)` on every frame, written by `dockMotionStyle(progress, offset, pillMargin, restInset)` (`dockLift`). Pinned at both rests: offset 0 with a 34 pt inset paints 42, offset 336 paints 344 (the old `inset + 8` and `overlap + 8`). A keyboard dragged to 0 leaves the dock at its rest instead of 34 pt below it and jumping at `keyboardDidHide`. **Unit-proven** (`composer-presentation.test.ts`) |
| Deviation from the architect's literal form | the plan put the whole `8 + max(offset, inset)` in one margin with carrier padding 0. The inset stays **carrier padding** (always, keyboard up or not) and the margin carries only the excess over it: the painted bottom is identical, but a margin of `inset + 8` at rest is the off-scale step U-42 refuses (the same split `dialog.tsx` makes). At rest the margin is exactly 8 |
| The drag | `onInteractive` in `keyboardMotionHandlers` writes the frame's height (`rideOffset`) into the lift, raises the screen's lift hold on its first frame and takes the offset from any tween in flight. Unit-driven in Node (`keyboard-motion.test.ts`) |
| The release | iOS reports a finger drag only as `onInteractive` frames: the library emits no start for it and **no end when the keyboard springs back up**. A held store frame would strand the lift at the last drag height, so a store frame while `interactive` TWEENS the lift to its overlap and frees the flags (`frameAction(visible, motionActive, interactive)`). A dismissal's release is followed by the library's `onStart`, which cancels that tween and rides the hide. **Reasoned from the library source and unit-sequenced; not yet seen on a device** |
| iOS | the transcript's own `keyboardDismissMode="interactive"`; no gesture area |
| Android 11+ (API 30) | `<KeyboardGestureArea interpolator="ios">` around the transcript host and `keyboardDismissMode="none"` (`on-drag` closes at drag start and fights the gesture). `ios` means only a swipe that touches the keyboard moves it |
| Android 10 and older (minSdk 24) | no finger-following: `keyboardDismissMode="on-drag"`, a timed close at the start of the drag (`keyboard-drag.ts`) |
| Where a drag starts | **v1: at the keyboard's top edge on both platforms**, as UIKit itself does. The spec's composer-top start needs `textInputNativeID` on the field (`Textarea` has no passthrough) and, on iOS, an accessory view that RN would count into the keyboard frame, breaking the single frame source. Not attempted; recorded as the architect's fallback |
| Compaction | the keyboard pins the card (`composerPinsCard`), so the drag never shrinks the dock and the pin lifting at `didHide`, after the drag ended, does not either. Unit-proven (`composer-compaction.test.ts`) |
| Focus | the field stays focused through the drag; a release that closes the keyboard blurs it (the system's dismissal), a release that reopens keeps focus |
| Reduced motion | the ride and the drag are direct manipulation and are unchanged; only the card/pill morph honours Reduce Motion |

**The transcript tail during a held drag: Option 0 (accept the gap, snap on release).**
The composer is a flex sibling under the list, so each drag frame resizes the
viewport, and `pinTail` stands down while the reader's finger holds the list
(`scrollHold.active`). Whether a blank band opens above the composer until the
release, or the platform clamps the offset and the last row rides down with it, is
**not measured**: the native run that would have shown it never got past the dev
client's launch (below). Option 1 (a per-frame `scrollTo` on the UI thread)
was not built: it cannot be proven in Node, its double-scroll against the
scroll view's own pan is exactly what a recording must show first, and shipping it
unseen trades a possible cosmetic gap for a possible jitter. The architect's kill
criteria stand for whoever records it: a last-row-to-composer gap off by more than
2 pt or a jump over 4 pt on release means Option 1 or 2 is needed.

**Native evidence status.** `e2e/maestro/keyboard-drag/keyboard-drag.yaml` is the
flow (cancel, dismiss, raise, three slow 1500 ms swipes from the transcript into
the keyboard, recorded out of band with `simctl io recordVideo`). It has **not run**:
Xcode 27.2's only SDK is iOS 27.2, and an app linked against it asserts at launch
(`___UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption`, the app has no
UIScene adoption), which the hosted `macos-26` runners do not hit. Patching the
binary's recorded SDK to 26.0 launches it; an unsigned simulator build then has no
keychain entitlement, so the relay connect fails with "secure storage refused".
That is a host problem, not a product defect.

### Glass (iOS)

The shell draws `expo-glass-effect` Liquid Glass when the host's `useChromeGlass()` says so (iOS 26, glass API available,
Reduce Transparency resolved **off**); the home and the session screen each take
ONE decision and pass it as `glass`. It is **fill only**: the shell's glass is an
absolutely positioned `ChromeSurface` layer clipped by the shell's own animated
shape, so the box, radii and every target are identical to the solid frame. The
controls on the card sit on the shell's one material and take no capsule of
their own (the folder and run-settings controls are transparent icon buttons,
like attach's glyph and the mic). The solid fallback is unchanged (`elevated`
on the shell), the `border-control` ring stays the rim, and **attach and send stay opaque** in both
branches so `on-accent` on `accent` never depends on what scrolls behind the
glass. The shell's glass layer takes a fixed 24 pt radius
(`COMPOSER_GLASS_LAYER_RADIUS`, the smallest the animated shell ever reaches), so
the shell's clip is always the only shape. No web frame can show glass (the module renders a plain view there).

### Home's use of it

Home (S4) mounts the same composer and passes its `folder`: the folder a new
conversation would start in, its source (the computer's default or the
reader's pick), and whether it can still change. Before the start the folder
sheet lists the computer's folders under the full path; once the conversation
has started it shows the path read-only, because the relay accepts a folder only
when a conversation starts (`StartSessionRequest.cwd`). The session view passes
its own folder, always read-only. The run-settings sheet applies the model and
effort with the start body on home and with `set_model` / `set_effort` in a
session.

The home also passes `fieldRef` — a handle to the platform field — because
*New chat* (in the conversations panel) closes the panel and puts the caret in
the field it names. The session view leaves it out and the internal ref is used
as before.

The composer's foot position is invariant on home too: suggestions and the
splash sit *above* it, and when the region stops fitting it scrolls
(`keyboardShouldPersistTaps="handled"`) rather than pushing the field down. The
folder and model read failures are inset `Alert`s (16 pt inset, radius 10, one
Retry) stacked above the composer, never a full-bleed Banner: a notice shortens
the free band and the hero re-centres in what is left, while the composer's box
is the same with or without it (`home-composer-invariant.test.ts`).

### The send / steer / stop morph

This is the state machine, and it is the part a naive port gets wrong:

| Session state | The primary control |
|---|---|
| Idle, draft empty | disabled: fill `sunken`, ink `ink-disabled`, glyph `↑` |
| Idle, draft present | `accent` fill, `↑`, **op `prompt`** |
| Streaming, draft empty | `accent` fill, `↑`, **op `steer`** — same control, same place, different command |
| Streaming, draft present | as above; the stop control appears beside it |
| Sending | label `…`, control disabled, width pinned |

**The button never changes size or position while morphing.** A control that
swaps its label for a spinner changes width and moves everything after it, which
on a phone means the send button moves under the thumb that is about to press it.

### After an abort

The client shows a **resume** affordance driven by the wire fact
(`stop_reason === "aborted"`), not by a guess: `Retry earlier instruction`, with a
hint when a queued instruction must be resolved first. A refusal surfaces as text
beside it.

---

## 13. The pending card (approval, and ask)

**Existing implementation:** `components/pending-card.tsx`.

Pinned above the composer, the **most prominent object on the screen**, because a
question for the reader is the only thing that needs a decision.

### The three regions, and the contract between them

| Region | Rule |
|---|---|
| Meta row | `shrink-0`, pinned **above** the scroller: `approval requested · bash` |
| Body | `min-h-0 flex-1`, scrollable: title, detail, options |
| Controls | `shrink-0`, pinned **below** the scroller: Approve/Deny, and the error line |

**Content may scroll; the control that answers the card may not.** This was
learned from a measured failure: putting the whole card in one scroller capped the
card correctly and then let the *decision* scroll out of reach — an approval with a
long detail arrived with `approve` showing **30 of its 44 px at 390×844 and 0 of
44 px — invisible — at 360×780**, where the uncapped card before it had shown both
buttons whole. The stale-tap error landed ~26 px below the fold for the same
reason, so a refused tap greyed every option out and explained nothing.

### Anatomy

| Part | Binding |
|---|---|
| Frame | fill `accent-wash`, border `accent-border`, `radius.md` (10), padding 10 |
| Meta row | `meta` in `accent`; the tool name in `mono-sm` `ink-dim` |
| Title | `body` + `font-medium` |
| Detail | `body-sm` `ink-muted`, `pre-wrap` (a command keeps its own line breaks) |
| Approve | `primary`, 44, `flex: 1` |
| Deny | `danger`-variant, 44, `flex: 1` |
| Remember | a 44-high row with a 16 checkbox, `accent` tick |
| Free-text answer | field at `surface`/`elevated`, `border-control`, 16pt; **masked when the ask is a secret** |
| Error line | `body-sm` in `danger`, inside the pinned controls region |

### Multi-question asks

A card with several questions shows `Question N of M` and **re-renders the whole
card** for the next question, keyed on `request_id` + `question_index`. The key
lives at the render site, not inside the component, because a component cannot key
itself — and without it a stale `busy` flag leaves the next question's options
disabled and untappable, and a stale draft carries a typed answer forward.

### Ask options

Each option is a tap target with its **consequence line** under it — an option
without a consequence is a guess the reader has to make. Options are capped to a
fraction of the column with a **fade at the cut edge**, not a "more" row: the cap
was measured costing first-glance options 6→3 at 390×844, and a pinned row would
give back the space the cap just bought.

---

## 14. Transcript rows

**Existing implementation:** `components/transcript.tsx`, `components/tool-row.tsx`,
`components/working-line.tsx`, `components/markdown.tsx`.

| Row kind | Treatment | Ink |
|---|---|---|
| **user** | borderless fill, `max-width: 85%`, right-aligned, fill `user-bubble` (solved ≥ 1.25:1 on `canvas` in every theme — a panel ground is 1.06–1.20:1 and does not read as a card on a phone), **no border and no accent edge**, `radius.md`, padding 12/6 | `body-read` in `ink` |
| user, steer | no accent edge, no fill: a quiet right-aligned block | `body-sm` in `ink-muted` |
| **assistant** | no bubble at all: plain column, full width, markdown | `body-lg` in `ink` |
| tool | one line + a disclosure (§ 15) | see § 15 |
| parent / subagent / peer | labelled block, **no edge rule**: the kind's glyph (`↔` peer, `↳` parent/subagent; `accent`, `ink-dim` for a subagent) in the fixed glyph box, then a `meta` label | `body-read` in `ink` |
| notice / compaction | glyph in the fixed 16pt `mono-sm` glyph box (the tool row's), then text; glyph in the severity colour | `body-sm` |
| working line | spinner glyph + verb + elapsed, in-place, the **only** in-progress indicator | `body-sm`, label in `shimmer` |

**The assistant's turn has no bubble.** A bubble is a container for something the
reader is separating from other things; the answer is the page.

**One animation per thing.** While a turn streams, the assistant row simply grows
and the working line carries "alive, what it is doing, and for how long". A second
in-progress animation elsewhere is a defect.

### The user's own attachments render inline

An image the reader sent is part of the turn, not a `[image attached]` note. The
attachment component owns its own loading and failure states so a flaky fetch
never shows a broken glyph or reflows the bubble.

**160pt tall, aspect preserved, never cropped** — the relay's own frame. The
height is the same in every state (loading, shown, unavailable), so a late or
failed image never moves the text under it; before the picture's ratio is known
the frame is a 160pt square, and a generated image's progress is drawn in that
same square. A wide image is contained inside the column, not pushed past it.
An image is fetched once: the source is kept across the row leaving and
re-entering the list, so scrolling back to it shows the picture, not a second
loading state.

### A Mermaid diagram renders as a figure

A closed ```` ```mermaid ```` fence in an answer draws as a diagram (Pele, painted
with `react-native-svg`); an open fence stays a plain listing until it closes, and
a source Pele cannot draw stays a listing under a one-line notice.

- **Frame:** the code block's geometry (1pt `hairline` border, `rounded-sm`, a
  header strip with the language) on `surface` rather than `sunken` — a figure on
  a card, a listing in a well. Pele paints its own ground as `surface`.
- **Colour:** only the app's roles, mapped as the desktop does: nodes `elevated`
  with a `border-control` stroke, edges and secondary text `ink-muted`, labels
  `ink`, chart series `accent`, `accent-alt`, `warning`, `danger`, `info`,
  `success`. A theme change redraws it. Rows in `palette-rules.mjs` (`diagram/*`)
  assert the pairs.
- **Size:** full size when it fits the column, shrunk to no less than 0.85 (so the
  12pt labels stay near 10pt), then it scrolls **sideways only**; a vertical drag
  always scrolls the transcript.
- **Tap** opens the full-screen viewer, as the Team Bridge image viewer does: the
  drawing at full size (or as wide as the window, up to 3x), panned with one
  finger; pinch-zoom on iOS only (Android and web have none). The header's 44pt
  button copies the source.
- **Not scaled with the reader's text size:** the drawing is a graphic, so its
  labels stay 10-14pt while the prose around it scales (accepted gap).
- **Too large** (past 1.5M pt² or 5,000pt on a side at the scale it would be
  drawn): a one-line notice and the listing, because a native view is one surface.
- **Reader without sight:** the control is named "<kind> diagram: <title or first
  label>" and carries the Mermaid source as its value; the drawing is hidden.

**No edge rules, no boxes around a turn.** Whose turn it is comes from alignment
and fill (the reader's), a glyph and label (another participant's), or nothing
at all (the answer). A rule down the side of a message is not part of this kit.

---

## 15. Tool row

**Existing implementation:** `components/tool-row.tsx`.

```
✓ read   design/tokens/tokens.json                       0.4s   ▸
✗ bash   magick montage … (no font)                      0.9s   ▸
✓ edit   design/tokens/tailwind-preset.js         +18 −4  1.2s  ▾
```

### Anatomy

| Slot | Binding |
|---|---|
| State glyph | fixed 16pt box, `mono-sm`, left-aligned, **identity colour** (see below) |
| Name | `trace` (13/1.5, **sans**) `ink-muted`, `min-w-0 truncate` |
| Summary | `trace` `ink-dim`, `flex-1 truncate` — one step with the name, told apart by ink |
| Diff counts | `mono-sm`: `+N` in `success`, `−N` in `danger`; **suppressed when both are zero** |
| Elapsed | `mono-sm` `ink-dim`, `tabular-nums`, `shrink-0` |
| Disclosure | `▸` / `▾` in `ink-dim`, only when there are details |

**The row has no fill and no border, in any state.** Running, queued, composing
and failed rows are the same borderless line as a finished one; the glyph's
colour is the state, and the running glyph pulses. A row drawn as a filled card
is a defect, however useful the fill looks for scanning.

### The glyph is a text glyph, not an icon

| State | Glyph | Colour |
|---|---|---|
| composing | `⟳` | `ink-dim` |
| queued | `⋯` | `ink-dim` |
| running | `⟳` | `accent`, pulsing (opacity, native driver; still under reduced motion) |
| done | `✓` | `success` |
| failed | `✗` | `danger` |
| interrupted | `–` | `warning` |

**Eight characters, not an icon font.** They were chosen because they survive
every system font and never render as tofu — the shipped client moved *off*
`⟳ / ☐` codepoints for exactly that reason and then kept them where they are
drawn from a font that has them. A second pen for state is a second visual
language for one idea.

### The expanded row

- **The args block is hidden for `write`/`edit`/`apply_patch`/`patch`**: their
  args *are* the diff, and showing both says the same thing twice.
- The diff block is bounded (`max-height`) and scrolls, **wrapping** its lines
  (`pre-wrap`): a horizontally-scrolled diff on a phone is a gesture the reader
  has no cue to perform.
- **Diff line tints** come from the diff roles and are asserted against the well
  in both themes — see `brand-kit.md` § 2.6, where the dark tints had to be
  re-solved because the dark wash measured 1.11:1 inside the well.
- Interrupted or aborted tools keep their partial output and say so.

---

## 16. Todos panel

**Existing implementation:** `components/todos-panel.tsx`.

| Slot | Binding |
|---|---|
| Header | `tasks` + `n/m` in `mono-sm` `ink-dim`; the disclosure chevron |
| Closed by default | Yes — an auto-expanded list pushed the conversation off the screen on a phone |
| Body | capped to a fraction of the column, scrolls internally |
| Glyph | `☐` pending `ink`, `☑` done `success`, `~` blocked `warning`, `-` dropped `ink-dim` |
| Row text | `body-sm`; done → `ink-dim`, dropped → `ink-dim` + line-through, blocked → `ink-muted` + the reason in `warning` |
| Held shut | while a decision is pending, and the header is **dimmed per-part** (`opacity-60`), never as a whole |

**Held-shut dimming is applied per part, not to the header.** `opacity`
composites the whole subtree, so a blanket dim also dims a failure count that must
stay legible in exactly the state that dims it (measured: `3.30:1` dimmed against
`7.08:1` undimmed).

**A headerless flat list is legal**: one phase named `Todos` is the implicit
carrier and renders without a header, matching the TUI's `_IMPLICIT_PHASE` rule.
Keep that string in sync or the two surfaces will disagree about the same list.

---

## 17. Subagents panel

**Existing implementation:** `components/subagents-panel.tsx`,
`screens/agent-view.tsx` (the drill-in).

| Slot | Binding |
|---|---|
| Status glyph | 16pt column, `mono-sm`: running `⟳` `accent`, done `✓` `success`, failed `✗` `danger`, interrupted `–` `warning` |
| Label | `body-sm` `ink`, `truncate` |
| Metadata | `meta` `ink-dim`: the agent kind · effort |
| Elapsed | `mono-sm` `ink-dim`, `tabular-nums`, `shrink-0`; **`null` contributes nothing** (a roster with no age for a child shows no clock, not `0s`) |
| Summary row | `N agents` · `N failed` in the header, **never dimmed** |
| Drill-in | a full-height sheet/route: the subagent's own prompt, conversation tail and outcome |

**A nested roster is indented, not nested in a card.** Depth is carried by
indentation and the metadata line, because a card inside a card inside a panel on a
390-wide screen leaves ~300 pt of text.

---

## 18. Connection status pill

**Existing implementation:** the `connected` flag rendered as text in
`screens/session-list.tsx` and `screens/session-view.tsx` (`"connecting…"` /
`"no sessions running"`).

| State | Fill | Ink | Text | Dot |
|---|---|---|---|---|
| connected | none (in the header) | `ink-dim` | the session's own state words | `success` |
| connecting | `warning-wash` | `warning` | `Reconnecting…` | `warning`, pulsing |
| disconnected | `danger-wash` | `danger` | `Offline — reconnect` | `danger` |
| degraded (SSE cut, retrying) | `info-wash` | `info` | `Reconnecting… the stream was cut at 60s` | `info` |

**The pill is the one place a message may be a full sentence**, because "the
relay cut the stream at 60 s" is information the reader needs and cannot infer.

**SSE is cut every 60 s by design** (the gateway's `MAX_STREAM_SECONDS = 60`), so
`degraded` is a normal state, not an error: the client must reconnect seamlessly
and say so quietly, and must never present a 60-second cut as a failure.

---

## 19. Skeleton

| Property | Value |
|---|---|
| Fill | the pair is a property of the GROUND: on the **canvas** `elevated` → `sunken`; on a **raised** surface `sunken` → `canvas` |
| Shape | three bars for a transcript, one row per list item |
| Animation | a gentle brightness pulse at 1.4 s: a layer in the dimmed colour fades over the resting bar (opacity, native driver), one shared loop for every bar on screen |
| Under reduced motion | the pulse stops; the bars keep their resting tone |

**The pair flips with the ground, and getting it wrong was measured on both.**
On the canvas, `sunken` is the wrong RESTING fill: at ~1.1:1 (`sunken` on
`canvas` measures 1.06:1 dark / 1.07:1 light) a `sunken` bar vanishes in a still
frame, so the loading state reads as an empty one. On a surface that is itself
raised — the conversations pane draws on `elevated` — the same reasoning flips:
an `elevated` bar vanishes into its own ground (1.00:1, the same-colour failure
of the 2026-10-11 pass), so the raised ground pairs `sunken` resting with
`canvas` dimming (1.25:1 / 1.19:1 dark against the surface it sits on). Both
pairs keep every pulse end a visible step off the ground it is drawn on, and the
resting tone must be visible without the animation, because the animation is the
first thing reduced motion removes. `Skeleton`'s `ground` prop names the case;
the contrast contract carries both rows (`skeleton/bar`, `skeleton/bar-raised`).

---

## 20. Empty state

| Slot | Binding |
|---|---|
| Fill | none — the page ground |
| Mark | the logo mark at 48, `ink-dim`, `aria-hidden` |
| Headline | `body` in `ink-muted` — **not** a display step, and never a marketing line |
| Second line | `body-sm` `ink-dim`, the *action* the reader can take |
| Action | one `outline` button, or nothing |

**Empty is not an error.** An empty session list says what to do
(`start one below, or from the TUI on your machine`); it does not apologise and it
does not show a warning colour.

**An empty state with no second line is a dead end** — the copy work is to name
the next action, and the shipped client does.

---

## 21. Error and degraded banner

A full-width banner at the top of the list when the relay is unreachable, distinct
from the inline alert (§ 9) in that it is **the page's status**, not a response to
an action.

| Property | Value |
|---|---|
| Fill | `danger-wash` / `warning-wash` |
| Border | 1px bottom `danger-border` / `warning-border` |
| Ink | `ink` with the leading word in the semantic colour |
| Glyph | `✗` / `!` |
| Action | **one** — `Retry`, in the same banner |
| Exit | on the first successful poll; never a manual dismiss that hides a real failure |

---

## 22. Layout primitives

| Primitive | Rule |
|---|---|
| **Screen** | `canvas` fill; the header is opaque (a translucent header over a scrolling transcript is unreadable at 14 pt) |
| **Safe area** | `top` on the header, `bottom` on the composer (`max(inset.bottom, 8)`), `left`/`right` in landscape |
| **Column** | One 390-ish column, 16 gutters; the transcript caps its **measure**, not its width, and centres on a tablet (`maxContentWidth` 560–640) |
| **Stack tiers** | 4/8/12 inside a component, 12/16/24 between components, 32/48 between sections |
| **The container owns the gap** | A component does not carry its own outer margin |
| **Tablet** | Above 700 pt: list (360) + detail (640), collapsing to one column at half a split (~320). A two-column layout that does not collapse is a defect |
| **Landscape** | The column caps at 620 pt and centres; a 45-character measure across a 900 pt screen is unreadable |

---

## 23. Component-level anti-patterns

1. A hex in a component instead of a role.
2. A shadow on in-flow content.
3. A scale or transform on press.
4. `opacity` for a disabled state.
5. A circle-and-animation for danger where a word would do — or the reverse.
6. A spinner where the label could stay.
7. A tooltip as the only affordance on a touch surface.
8. An icon-only control with no accessible name.
9. A row whose height is fixed while its text can grow.
10. A fixed-height panel whose last row can clip.
11. A button that navigates.
12. Two in-progress animations for one operation.
13. A second pen (icon font) for state that text glyphs already carry.
14. A placeholder used as a label.
15. A horizontal scroller with no cue that it scrolls.
16. A cap with no signal that there is more, on content a reader must see.
17. A colour-only signal for selection, danger or status.
18. `pointer-events: none` on a disabled control (it removes the cursor feedback that says "disabled" rather than "broken").
19. A platform-default control (native alert, native picker) dropped into a themed screen and left unstyled.
20. A haptic on a state change that has no visual change.

---

## 24. What ships first

An implementation order that keeps the app usable at every step, because each
stage is a real screen rather than a component gallery:

| Stage | Primitives | The screen it makes usable |
|---|---|---|
| 1 | Screen, ListRow, Skeleton, Empty state, Connection pill | The session list |
| 2 | Transcript rows, Tool row, Markdown, Working line | Reading a session |
| 3 | Composer, Sheet, Chip | Sending a message, switching model |
| 4 | Pending card (approval, then ask) | Answering the agent |
| 5 | Todos, Subagents, Agent drill-in | Watching the work |
| 6 | Toast, Alert, Dialog, Segmented | The polish pass |
