# Native diagram readability: comparison evidence

The Journey’s six numbered badges and leftward delivery arrow became easier to see at 820 px without changing what the diagram says or how it connects. The larger correction labels were also easier to read, but reduced line clearance and added a validation warning, so the published Journey keeps the smaller labels. The Light installation and Dark orders examples were unchanged controls. This comparison follows the [readability decision’s adoption rule](../diagram-readability.md#confirmation); it does not compare layout engines.

## Read the paired examples

If you installed DrawMe from npm, use the source and image links in the table below. The package includes this guide but not the evidence files; each asset link points to the exact reviewed revision. In a repository checkout, the files are beside this README or under `fidelity/`. [SHA256SUMS](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/SHA256SUMS) lists every copied asset and pins its original digest.

The original sources were frozen from the examples at `cb798e1`. Each row links editable XML and a full-page static PNG. Open the image at 1× (one image pixel per CSS pixel), with no crop or zoom. Try the questions below before reading the answers or opening the sources.

| Fixture / capture ID | Editable source | Full-page PNG |
| --- | --- | --- |
| Light installation, original A2 and independent unchanged control D9 | [Light XML](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/light-original.drawio) | [A2][light-png] / [D9][light-png], 820 × 620 |
| Multi-color Journey, original B7 | [Original XML](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/journey-original.drawio) | [B7](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/B7.png), 820 × 647 |
| Journey, trial 01 after / trial 02 before, J4 | [Badge-only XML][j4-xml] | [J4](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/J4.png), 820 × 647 |
| Journey, trial 02 after / trial 03 before / selected, P6 | [Badge and delivery XML][p6-xml] | [P6](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/P6.png), 820 × 647 |
| Journey, trial 03 candidate (not selected), T3 | [Larger-label XML](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/seed-03-from-02.drawio) | [T3](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/T3.png), 820 × 647 |
| Dark orders, original C5 and independent unchanged control E3 | [Dark XML](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/dark-original.drawio) | [C5][dark-png] / [E3][dark-png], 900 × 810 |

[light-png]: https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/A2.png
[dark-png]: https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/C5.png
[j4-xml]: https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/journey-01-badges.drawio
[p6-xml]: https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/seed-02-from-01.drawio

A2 and D9 were generated and read separately but have identical bytes; the archive stores one copy. The same applies to C5 and E3. Later trials reuse these two independent observations per control, not new readings of the same PNG. The two unused Journey working copies (`seed-02-from-original.drawio` and `seed-03-from-01.drawio`) were byte-identical to the B7 and J4 sources, respectively, and had no separate captures. The Journey’s final embedded PNG is [separate from P6](#check-the-delivered-journey-png).

**Reader questions**

- **Light:** How do I install only for this project (command, settings scope/path and trust)? Starting at “In your terminal,” which way does the first arrow go, and what in-Pi command does it reach?
- **Journey:** Under what condition is a correction made and where does it return? Which path instead delivers?
- **Dark:** Which queue sends failed messages to the dead-letter queue, and under what condition?

## Reproduce the native captures

Use stock [draw.io Desktop 32.4.1](https://github.com/jgraph/drawio-desktop/releases/tag/v32.4.1) at `/usr/bin/drawio` (resolved to `/opt/drawio/drawio`), not a wrapper or sandbox override. The captures ran as an unprivileged user on Ubuntu 24.04.5 LTS, x86-64 Linux `7.0.0-44-generic`. Xvfb package `2:21.1.12-1ubuntu1.9` used the `xvfb-run -a` defaults: 1280 × 1024 × 24 and no TCP. Binary SHA-256: `7148eedc52bfae9c1a0535b4d381b6999fea4d7de54852702de0102d59c35e16`; `resources/app.asar`: `e64b9650c0b8241ca9a7d33b56386a385bceee63270cec701d3a467347b697e6`. The Fontconfig `2.15.0-1.1ubuntu2` host matches were Helvetica → Nimbus Sans (`NimbusSans-Regular.otf`, `fonts-urw-base35 20200910-8`), monospace → DejaVu Sans Mono and sans-serif → DejaVu Sans (`fonts-dejavu-core 2.37-8`), Arial → Liberation Sans (`fonts-liberation 1:2.1.5-3`). These are host matches, not a trace of Chromium’s font choice for each glyph. D-Bus messages did not stop the exports.

From the repository root, run the retained capture recipe with archive-relative inputs and a fresh output directory. Each call isolates its draw.io config, cache and data. `--size page --border 0` preserves authored margins without adding an export border. No layout, fit, crop, page-index override, transparency, theme override, XML embedding, animation or post-processing was used. The output is 8-bit RGB, non-interlaced.

```bash
(
set -e
cd docs/decisions/readability-evidence
sha256sum --check SHA256SUMS
out=$(mktemp -d)
render() {
  XDG_CONFIG_HOME="$out/$3-config" XDG_CACHE_HOME="$out/$3-cache" \
  XDG_DATA_HOME="$out/$3-data" xvfb-run -a /usr/bin/drawio --disable-update --timeout 30 \
    --export --format png --size page --width "$2" --border 0 \
    --output "$out/$3.png" "$1"
}
render light-original.drawio     820 A2
render light-original.drawio     820 D9
render journey-original.drawio   820 B7
render journey-01-badges.drawio  820 J4
render seed-02-from-01.drawio    820 P6
render seed-03-from-02.drawio    820 T3
render dark-original.drawio      900 C5
render dark-original.drawio      900 E3

file "$out"/*.png
cmp A2.png "$out/D9.png"
cmp C5.png "$out/E3.png"
for arm in A2 B7 J4 P6 T3 C5; do
  cmp "$arm.png" "$out/$arm.png"
done
printf 'Matched all eight captures in %s\n' "$out"
)
```

B7 → J4 is trial 01; J4 → P6 is trial 02; P6 → T3 is trial 03; B7 → P6 is the cumulative comparison. The trial helpers verified fresh-profile rerenders of J4, P6 and T3 against the retained bytes. If your renderer, fonts or view size differ, recapture both arms under the same conditions and report the difference instead of comparing unmatched images or assuming byte equality.

## Compare the reader answers

These are the trial reviewers’ image-only observations, recorded before opening XML or validation output for the comparison at hand. Reviewers knew most answers from the earlier work and generally knew the treatment. Neutral filenames did not make this blinded. The Light first-arrow answer was not in the recipe the control reviewer had read. No attempt was made to measure reading time, recruit unfamiliar readers, simulate color vision, or generalize across widths. No reader took a wrong turn or saw a clipped label, unrelated connector crossing or connector through an unrelated foreground shape in any intact arm. Passing through a backdrop boundary or touching the intended endpoint did not count.

### Light installation · 820 px

- **A2:** In the middle “Project · persistent” card (near x=310, y=275), `pi install npm:@senad-d/drawme -l` writes the project’s `.pi/settings.json`; it loads after project trust. In the right panel, change to the project, start `pi`, and grant trust after review. From “In your terminal,” the first arrow goes **straight down** (near x=675) to “Inside Pi · verify” and `/drawme-check`, not `/drawme`. The more prominent personal card can mislead a skim; the flag (lowercase L), path and trust text took care to read.
- **D9:** In the independently generated control, the reviewer again read the project command and settings/trust in the middle card (near x=310, y=288–301) and had to check the switch and path twice. From the bottom of the terminal card, the straight downward arrow again reached `/drawme-check` before `/drawme`. Explicit card labels, sequence and arrows carry the meaning without hue.
- Source check: `e-start-verify` goes `start → verify`; `e-verify-describe` is the next edge. The numbered panels take the reader from preparation through scope choice to first use.

### Multi-color Journey · 820 px

- **B7 → J4:** On each image the small `finding; retries < 8` label (~460, 416) sends the reader from “4-pass gated review” down/right to **Correct the current pass**. The dashed `revalidate` route goes right/up into **Validate** (~689, 402), not straight back to review. The separate solid arrow goes left from review into **Deliver** (~218, 368). Both answers were correct before the change. J4 makes the numbers clearer, especially #6; it does not make the correction or delivery route clearer.
- **J4 → P6:** Both arms gave the same condition and return, and the same leftward delivery route. In J4 the thin delivery tip took a deliberate look; in P6 the darker shaft and left-facing tip were easier to pick out on lavender and white and against the green Deliver card. The dashed return and both small labels still took attention.
- **P6 → T3:** Both arms again gave `finding; retries < 8` → Correct → dashed right/up return to Validate, and separate leftward delivery from review. In T3 the fuller labels were easier to read without magnification. They sat closer to their lines, but the reviewer saw no struck glyph, masked segment or lost tip.
- **B7 → P6 cumulative:** A fresh reread of both retained PNGs found the same answer and easier-to-spot badges and delivery stroke. The upper authoring row reads left-to-right, the quality row right-to-left; this remains a possible wrong turn when skimming. The title and subtitle scope the main flow to an available CLI, with fallbacks below. Box names, numbers, arrowheads, the wave-ended Deliver card and solid/dashed patterns convey meaning without relying on matching hues. The delivery edge is unlabeled in every arm; the reader infers the exit from the labeled correction branch and the footer’s “export and report unresolved findings” at eight retries, not from a second written edge condition.
- Source check: `e-review-correct` is `review → correct` with the finding condition; `e-correct-validate` is dashed `correct → validate` with `revalidate`; `e-review-export` is unlabeled `review → export`.

### Dark orders · 900 px

- **C5:** **Fulfillment queue** (~536, 385) sends repeatedly failed messages to **Dead-letter queue** (~725, 403) under the `maxReceiveCount` redrive threshold. The separate recovery note confirms repeated failures; no numeric setting or exact comparison operator is shown. The reviewer paused at the neighboring gray Notification route before finding the right endpoint.
- **E3:** The independently generated control again led from Fulfillment right/down/right into DLQ (~700, 402), with `maxReceiveCount` above and the repeated-failure note below. The far-right long gray connector bends back left/down to **Notification queue**, not DLQ. Distinguishing the two thin gray routes took deliberate tracing despite named queues, separate lanes and arrowheads that do not depend on hue.
- Source check: `e-deadletter` goes `fulfill-queue → dlq` and carries `maxReceiveCount`; `e-notify` goes `events → notify-queue`. The title, outbox subtitle, publish/fulfillment/notification lanes and recovery panel describe an illustrative AWS design, not a playback sequence.

## Findings and trial decisions

The ledger is ordered by failed applicable contrast and then observed reading effort; there were no wrong answers, lost facts or broken connections to rank above those findings. Contrast is `(Llighter + .05)/(Ldarker + .05)` on linearized sRGB relative luminance. Use 4.5:1 for ordinary text, 3:1 for large text (at least 24 CSS px normal or about 18.67 CSS px bold at the reading size), and 3:1 for essential graphics against adjacent colors. The 42-unit bold titles qualify as large at these widths; badges and branch labels are ordinary text. Nominal ratios use authored foreground/background colors confirmed against the render. Native spot checks use local RGB samples, which can blend with the background and vary by raster row. These checks are not WCAG conformance claims.

| Rank | Finding and controlled change | Measured result and disposition |
| --- | --- | --- |
| 1 · H1 | Six ordinary white numerals (~7.8 px), below 4.5:1. Trial 01 changes **only** `fillColor`: `step-1`–`step-3` blue `#3B82F6` → `#1E3A8A`; `step-4`–`step-5` purple `#8B5CF6` → `#4C1D95`; `step-6` green `#10B981` → `#064E3B`. | **Adopt J4** ([source][j4-xml]). Nominal blue **3.678 → 10.358:1**, purple **4.234 → 10.954:1**, green **2.537 → 9.719:1**. Six native glyph-core samples (1–6) **3.582 / 3.673 / 3.286 / 4.229 / 4.122 / 2.347 → 10.060 / 10.296 / 8.700 / 10.915 / 10.496 / 8.448:1**. Only 2,303 decoded RGB pixels changed, inside the badges. Retain the brighter legend swatches: no longer exact fill matches, but the roles, order and color-independent cues are unchanged. |
| 2 · H2 | Essential ~1.04 px delivery stroke. Trial 02 changes only `e-review-export` `strokeColor`, `#10B981` → `#064E3B`; width, head, direction, terminals and waypoint stay fixed. | **Adopt P6** ([source][p6-xml]). Nominal lavender `#FAF8FF` / white `#FFFFFF` / Deliver fill `#ECFDF5`: **2.408 / 2.537 / 2.408 → 9.227 / 9.719 / 9.226:1**. On lavender and white, the main shaft row **1.927 / 1.992 → 4.404 / 4.528:1**; head core against Deliver fill **2.435 → 9.481:1**. Only 537 pixels changed, confined to the arrow footprint. Keep the thin stroke: the weaker raster row remains **2.236 / 2.261:1**, and the blended tip/outline contact **2.252:1**. These local limitations are not a pass for all pixels. |
| 3 · H3 | Two correction-route labels need care at ~7.8 px. Trial 03 changes only `fontSize`, 15 → 18 (~7.79 → 9.34 px), on `e-review-correct` and `e-correct-validate`; it does not change text or offsets. | **Reject T3; retain P6** ([selected source][p6-xml]). The same `#64748B` on white is **4.759:1** nominal. Native glyph peaks **3.602 / 3.621 → 4.436 / 4.500:1**; ink boxes **62 × 9 → 76 × 10** and **36 × 7 → 42 × 8 px**. Ink clearance **5 → 4** and **6 → 5 px**; 1,654 changed pixels were label-local. No painted strike at 820 px, but the enlarged finding label’s estimated box meets a segment and triggers one new actionable warning. The easier read did not justify the reduced clearance and warning. Offset changes and clearance at other scales/fonts were not tested. |
| Control · H4 | Light’s tiny command switch, path and trust detail (~8–8.5 px); the brighter personal card can distract. | **Unchanged A2/D9; no gain.** `#64748B` / white **4.76 → 4.76:1** nominal; on accent `#EFF6FF`, **4.37 → 4.37:1**. Native flag and settings/trust samples were ~3.23 and ~3.99:1 on white. The first arrow stays clear (blue on `#F8FAFC`: **4.94 → 4.94:1** nominal, ~4.99:1 native). Both independent reads got the command, scope and first endpoint right; the small type and accent-card contrast remain limitations. |
| Control · H5 | Dark’s short redrive stroke is thin (~0.88 px) and resembles the nearby Notification connector. | **Unchanged C5/E3; no gain.** `#94A3B8` label on `#0B1220` **7.30 → 7.30:1** nominal; `#64748B` stroke on `#0F172A` panel and `#0B1220` corridor **3.75 / 3.93 → 3.75 / 3.93:1** nominal. One outgoing stroke sample stayed ~2.30:1; its head was ~3.69:1 against the panel, ~2.14:1 at receiver fill contact. Both reads found the right queue and condition after tracing. Preserve the static control and its existing motion assets, not a claim about playback. |

To repeat the spot checks, sample the PNG directly at the coordinates below (origin at the upper left), not a screenshot or a scaled view. For luminance, divide each RGB channel by 255, linearize with `v / 12.92` for `v ≤ 0.04045` or `((v + 0.055) / 1.055)^2.4` otherwise, then use `L = 0.2126R + 0.7152G + 0.0722B`.

| Comparison | Foreground sample locations | Background |
| --- | --- | --- |
| B7 → J4 badge cores, 1–6 | `(50,147)`, `(329,147)`, `(610,145)`, `(610,314)` → `(610,317)` for badge 4, then `(331,317)` and `(51,316)` | Respective flat badge fill in each arm |
| J4 → P6 delivery stroke and head | Shaft `(300,367)` and `(250,367)`; weaker row at y=368; head core `(223,367)`; blended contact `(218,367)` | Lavender `(300,364)`, white `(250,364)`, Deliver fill `(212,367)` and outline `(217,375)` |
| P6 → T3 correction glyph peaks | Finding `(452,416)` → `(466,415)`; return `(645,475)` → `(659,475)` | White label backplates |
| A2/D9 Light flag, settings/trust and first arrow | `(476,285)`, `(410,299)`, `(675,259)` | Respectively `(467,283)`, `(309,296)`, `(670,222)` |
| C5/E3 Dark redrive label, outgoing stroke and arrowhead | `(584,372)`, `(563,385)`, `(695,402)` | Respectively `(597,365)`, `(562,380)`, and both `(647,398)` (panel) and `(703,396)` (receiver fill) |

**Other retained limits.** The purple dashed return is ~0.78 px: `#8B5CF6` against `#FAF8FF` is nominally 4.02:1 (3.86:1 against the target fill), but the native dash sample at (689, 439) is **2.102:1** in every Journey arm. The line and labels still take care to follow; the dash pattern and upward tip prevent confusion with solid delivery in these reads. The lighter raster stroke, same small correction type and row reversal remain limitations, not improvements. No routing trial was run. An uninspected width, engine, reader group or playback is unverified, not a negative result.

## Check native editability

`drawio_validate` is the structural check, not a way to score a reader’s answer. To repeat it, load DrawMe in Pi and run `drawio_validate` with `input` set to each `.drawio` path in the table above. The trial helpers also captured the repository validator’s default results. Every arm was complete; throughs, crossings, overlaps, anchors and total were each **0**, with **0 errors** and **no unchecked routes**. All 2 Light, 7 Journey and 12 Dark connectors had explicit waypoints. The original, both adopted Journey arms and Light had no warnings or observations. Dark had no warning and one informational observation: 12 stored motion steps lasting 10,360 ms. T3 alone had one actionable warning, not a painted collision: `edge label 'e-review-correct' likely sits on a bend or another segment of its own connector`.

Reversing the scoped style substitutions in each trial reproduced all predecessor bytes, and ordered XML tree comparisons agreed. This preserves page, IDs, containment, shape data, labels, unused styles, geometry and waypoints, edge terminals, and any motion data. The final cumulative Journey delta is seven style substitutions (42 byte positions); both correction labels remain `fontSize=15`. All Journey arms have one page, 40 cells, 31 vertices and seven waypointed edges.

To repeat the attachment check, first make a disposable copy of each arm. Open it in stock Desktop, drag the named node, save, close, reopen the saved copy, and repeat the [native capture](#reproduce-the-native-captures) at its fixture width. Check that the edge still reaches or leaves the moved node; compare terminal IDs and waypoints in the saved graph. Reviewers used actual pointer drags in Desktop on isolated 1650 × 1200 Xvfb displays with Openbox. The linked images show the resulting saved/reopened editor state and the subsequent native raster; neither represents an alternate design. GUI serialization can rewrite XML metadata and formatting, and fixed waypoints can create jogs after a move.

| Arm and node moved (authored coordinates) | Saved evidence | Attachment observed after reopen |
| --- | --- | --- |
| Light A2/D9 · Verify `(25,245) → (40,295)` | [Light move files][baseline-moves], `light-*` | `start → verify` tip follows the card, from ~(675,265) to ~(683,290). The fixed waypoint on the following edge creates a tight hook over the note on this moved copy; attachment passes, route cleanliness after an arbitrary move does not. |
| Dark C5/E3 · Dead-letter queue `(100,60) → (130,90)` | [Dark move files][baseline-moves], `dark-*` | Redrive tip follows the DLQ with a final downward jog, from ~(700,403) to ~(718,420); notification path does not move. |
| Trial 01 · Validate `(620,100) → (560,100)` in both arms | B7: [baseline move files][baseline-moves], `journey-*`; J4: [trial 01 move files](https://github.com/senad-d/DrawMe/tree/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/fidelity/trial-01) | Dashed `correct → validate` reaches the moved bottom-center port; tip shifts from ~(689,402) to ~(658,402). |
| Trial 02 · Deliver `(80,645) → (80,690)` in both arms | [Trial 02 move files](https://github.com/senad-d/DrawMe/tree/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/fidelity/trial-02), J4 `before`, P6 `after` | `review → export` tip follows Deliver, from ~(218,368) to ~(218,391); original terminals and waypoint retained. |
| Trial 03 · Correct `(250,300) → (290,305)` in both arms | [Trial 03 move files](https://github.com/senad-d/DrawMe/tree/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/fidelity/trial-03), P6 `before`, T3 `candidate` | `review → correct` follows with a jog along the moved upper border, from ~(513,437) to ~(533,440); dashed `correct → validate` still leaves Correct on its right and still enters Validate. |

[baseline-moves]: https://github.com/senad-d/DrawMe/tree/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/fidelity/baseline

## Check the delivered Journey PNG

The published [Journey XML](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/example/drawme-how-it-works.drawio) and [embedded PNG](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/example/drawme-how-it-works.drawio.png) matched the archived [selected XML][p6-xml] and [exact final PNG](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/selected-final.drawio.png) byte for byte. The final PNG is 2748 × 2165; it uses DrawMe’s bordered content export with embedding, not the native full-page capture flags. A CRC-checked extraction of its `zTXt` `mxGraphModel` chunk (inflate, then URI-percent-decode) yielded [the editable model](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/fidelity/final/public-embedded.drawio), byte-identical to the selected source. Both validated completely with zero errors, warnings, observations, unchecked routes and zero for all five counts.

The archive’s [820 × 646 view of the exact published pixels](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/public-pixels-820.png) is not a render from XML. The helper used Pillow 10.2.0 to resize the full image proportionally with `Image.Resampling.LANCZOS` and strip metadata from the derivative only. At 1× the reader again traced `finding; retries < 8` to Correct, dashed right/up to Validate, and the separate solid left route from Review to Deliver. No clipping, wrong turn, unrelated crossing or unrelated foreground through-shape was observed. Badge core samples stayed at **8.534–10.954:1** and the delivery shaft’s main row at **7.099 / 7.478:1** against lavender/white; the weaker row was still **1.287 / 1.311:1**. The labels remained small and the dashed return still faint. Those spot values reflect a different scale, border and downsampling from P6, so do not treat them as a third matched measurement or an accessibility evaluation.

To repeat that display check, resize the archived `selected-final.drawio.png` from 2748 × 2165 to 820 × 646 using those settings, then open the resized image at 1×. Keep the original PNG for the editability check; the display derivative is not editable source.

Desktop opened the exact XML and PNG as editable diagrams (`gui-exact-source.png`, `gui-exact-final.png` in the [final fidelity files](https://github.com/senad-d/DrawMe/tree/f6860f83d039b84a214fd1bc326654a5f9fb048f/docs/decisions/readability-evidence/fidelity/final)). On a disposable copy of the exact PNG, the helper dragged Deliver down (y=645 → 690), saved, closed and reopened (`gui-disposable-reopen.png`). In the saved `journey-moved.drawio.png`, its extracted `journey-moved-uncompressed.drawio` and the subsequent native raster `moved-native-820.png`, `review → export` remained attached at the right edge, with the original waypoint `(520,710)` and a final jog to the moved node. This real edit was never applied to the showcase. The publication check reused the movement evidence by input byte identity rather than relaunching Desktop.

For the final editable export, follow [Re-exporting after edits](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/example/README.md#re-exporting-after-edits). In a checkout, use `npm ci --ignore-scripts` and `npm run dev`, run `/drawme-check` in Pi to confirm the stock renderer, then use the command below **only when regenerating the showcase**. To verify without replacing it, instead copy the selected source to a disposable space-free path and pass that path to the command. An offline Pi run on a disposable copy reproduced the embedded PNG byte for byte in the pinned environment.

```text
/drawme-export example/drawme-how-it-works.drawio png
```

The publication check matched all 15 expected hashes: the two updated Journey files, three frozen original XML files, four independently captured control PNGs (A2/D9 and C5/E3), and the six unchanged shipped assets below.

| Asset (repository path) | SHA-256 |
| --- | --- |
| [`example/drawme-installation-guide.drawio`](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/example/drawme-installation-guide.drawio) | `b3b5d7a5f7270be35f88b9663ec978e836f4694ea69ec815f43840c428e9d85e` |
| [`example/drawme-installation-guide.drawio.png`](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/example/drawme-installation-guide.drawio.png) | `1346d9acf2f2c00ee3ff04b5fd9cde331105f9b13bb67cc193c52531c90b988f` |
| [`example/event-driven-orders.drawio`](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/example/event-driven-orders.drawio) | `a3266564a8771877a071ae335bc1895ef29a614a3a9b8582a840b8c2bb98137c` |
| [`example/event-driven-orders.drawio.png`](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/example/event-driven-orders.drawio.png) | `0f9bf7a72936e9a4e3dcdd2a1c904267d72751f349f4547c817c84437f75f7c0` |
| [`example/event-driven-orders.animated.svg`](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/example/event-driven-orders.animated.svg) | `2fc79c5034ca791bef8aeec19120abf3fc2981ab0a7f0aa6a7ec8c9c27964772` |
| [`example/event-driven-orders.storyboard.png`](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/example/event-driven-orders.storyboard.png) | `bacdc350479906b8c54d7fb00abc68467f34c0f6adc68481a584cdb98ea0d2e7` |

The [showcase text](https://github.com/senad-d/DrawMe/blob/f6860f83d039b84a214fd1bc326654a5f9fb048f/example/README.md#correctness-and-scope) still describes the same flow, installation scope and redrive relationship. Dark’s stored motion, standalone SVG and storyboard were controls for byte identity; playback, easing and timing were not checked.
