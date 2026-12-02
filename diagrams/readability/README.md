# Native readability comparison

## Questions and settings fixed before rendering

| Fixture | Reader’s question | Evaluator’s named trace (not shown to reader) |
| --- | --- | --- |
| Installation | How do I try DrawMe for just one Pi invocation, and does that change saved settings? | One-invocation command and persistence; also terminal `start` → inside-Pi `verify`. |
| How it works | If vision is unavailable but the draw.io CLI can render, how does review proceed? | Distinguish the `vision` note from `missing-cli`; also `correct` → `validate`. |
| Event-driven orders | Which queue sends failed messages to the dead-letter queue, and under what condition? | `fulfill-queue` → `dlq` at `maxReceiveCount`; distinguish the queue from the Lambda and the notification branch. |

Compare at 820 CSS px wide, auto height, no zoom, same display method. Freeze editable sources and rerender both arms with the same Desktop version, host fonts and final PNG parameters. Read one neutrally named render at a time with the same prompt and no feedback or source inspection by the reader. Both responses must be on record before checking against the authored facts. Read without hue separately. Keep the installation and user-journey controls unchanged. For orders, vary only the redrive connector’s stroke width; no palette, layout, label, or motion changes. Follow the [adoption and fidelity checks](../../docs/decisions/diagram-readability.md#confirmation); a gain in prominence alone does not qualify.

## Reader records (in presentation order)

Each image-capable reader got one question and the neutral image names for that fixture. They recorded the first response separately before opening the second image and received no feedback between reads. Prompts appended: “Trace the relationship in this image. Record your answer (or ‘cannot tell’), any ambiguity, wrong turns, visible route-throughs or clipped labels.”

### Event-driven orders

**tile-23:** The Fulfillment queue sends repeatedly failed messages to the Dead-letter queue when the SQS receive limit (`maxReceiveCount`) is reached. I followed the arrow right from Fulfillment queue, down a short jog, then right into Dead-letter queue. The receive-limit label is small but readable. No wrong turn: the line wrapping around the recovery box goes to Notification queue instead. I saw no line passing through another node or clipped labels along this trace.

**tile-56:** The Fulfillment queue sends repeatedly failed messages to the Dead-letter queue at the `maxReceiveCount` limit. The arrow leaves the right side of Fulfillment queue, bends down slightly, and points into Dead-letter queue. The dark line looping below the recovery box is a separate route to Notification queue; I did not follow it by mistake. The limit label is small but legible. I saw no route through another node or clipped labels along this trace.

### Installation

**tile-41:** I chose “One invocation · try it.” It says Pi starts without changing settings. `pi -e npm:@senad-d/drawme`. The scope note says Pi is already started, so I skipped the plain `pi` step and followed “Inside Pi · verify” to “Inside Pi · describe.” No arrow joins the one-invocation card to verify; plain `pi` is a possible wrong turn. No visible route-throughs or clipped labels.

**tile-68:** The “One invocation · try it” card gives this command and says it does not change settings: `pi -e npm:@senad-d/drawme`. The scope note says this already starts Pi. I went straight to `/drawme-check`, then followed the arrow to “Inside Pi · describe.” The jump to verify is implied, so the terminal column’s plain `pi` could look required. No visible route-throughs or clipped labels.

### How it works — first presentation

**tile-34:** I traced Author → Validate → 4-pass gated review → Deliver, then found the unconnected “No preview image attached” note: review structurally with validation and explanation, and report rendered review as skipped. The note doesn’t explicitly connect unavailable vision to this fallback or say whether the CLI still renders. No wrong turns, visible route-throughs, or clipped labels.

**tile-75:** Cannot tell. At the supplied size I can see only a fragment of blue text cut off at the right edge. I can’t read the label or see review steps or connectors, so I couldn’t trace a route or assess ambiguity, wrong turns, or route-throughs.

Evaluator display check after both records were in: tile-75 opens as the full image and is byte-identical to tile-34. The unread presentation above is on record, not scored as a diagram regression. A fresh reader saw the two images separately in the opposite order, without seeing the first result.

### How it works — repeat presentation

**tile-75:** I traced Author → Validate → 4-pass gated review. The separate “No preview image attached” note says to review structurally with validation and explanation and report rendered review as skipped. That fallback has no connector and does not explicitly name vision. I saw no wrong turns, lines passing through unrelated boxes, or clipped labels.

**tile-34:** I followed Author down to Validate and left into 4-pass gated review. The unconnected “No preview image attached” note says to review structurally with validation and explanation and report rendered review as skipped. The link to vision is implicit. I saw no wrong turns, lines passing through unrelated boxes, or clipped labels.

## Evaluator check and retained pairs

| Fixture | Reference source / final PNG | Trial source / final PNG | Reader key | Native PNG → capture (px) |
| --- | --- | --- | --- | --- |
| Event-driven orders | [17 source](frame-17.drawio) · [17 PNG](frame-17.png) | [26 source](frame-26.drawio) · [26 PNG](frame-26.png) | 17 = tile-56; 26 = tile-23 | 2570 × 2311 → 820 × 738 |
| Installation | [38 source](frame-38.drawio) · [38 PNG](frame-38.png) | 52 = same retained files as 38 | 38 = tile-41; 52 = tile-68 | 2811 × 2121 → 820 × 619 |
| How it works | [64 source](frame-64.drawio) · [64 PNG](frame-64.png) | 71 = same retained files as 64 | 64 = tile-75; 71 = tile-34 | 2748 × 2165 → 820 × 647 |

- **Orders:** Both correct. The authored `e-deadletter` goes from `fulfill-queue` to `dlq` and is labelled `maxReceiveCount`; the recovery note confirms that SQS handles repeated failures. Neither the worker nor the notification queue sends to this DLQ. No numerical threshold is specified. Frame 26 changes only that edge’s `strokeWidth=1.5` to `strokeWidth=2`; the line weighs a little more but remains secondary, and the same small label, direction, and endpoint were read in both arms. No removed reading defect or newly answerable question.
- **Installation:** Both correct. The `trial` card’s `pi -e npm:@senad-d/drawme` starts Pi without changing settings. The `load-note` distinguishes it from persistent installs; the terminal `start` → `verify` arrow belongs to the right-hand column, not to the trial card. The reader inferred going directly to `/drawme-check` in the session already started by the trial command; no new arrow was inferred as authored.
- **How it works:** Both complete repeat responses correct; the readable first presentation agrees. `vision` names structural validation plus explanation and says to report rendered review as skipped. This is separate from `missing-cli`, which also rules out rendering. The source does not draw a fallback connector. Separately, `e-correct-validate` is the dashed `revalidate` return from `correct` to `validate` in both arms. See the [independent example assertions](../../tests/examples.test.ts) for the authored installation, fallback and orders facts.

Across the three complete pairs, 6/6 answers were correct, with no observed actual wrong turn, visible through-route, or clipped label on the question trace. The first journey presentation was 1 readable and 1 unreadable; that attempt is not included in the 6/6 count. No task timing, eye tracking, or preference rating was collected. The orders candidate was shown first, and the journey repeat used the opposite order and another reader. Readers were image-capable agents, one per completed fixture pair, not a population sample. Source and key were withheld, but prior product knowledge and transfer from the first to second read were not controlled. The evaluator knew the design. These observations are about the named traces at this width, not all cells or viewports.

## Reproduction and equality

1. Copy the three [canonical editable examples](../../example/README.md) byte for byte. Duplicate the control inputs separately, and for the orders trial make only the stroke-width substitution named above. Frames 17, 38 and 64 were verified byte-identical to their respective canonical sources.
2. Use `drawio_check({})`, then `drawio_validate({ input })` on each source. Inspect a `drawio_export({ input, mode: "preview", width: 820, output })` for fit and routing. Then make the retained render with `drawio_export({ input, output, mode: "final", format: "png", scale: 2, border: 40, embed: true })`. Use the default first page and opaque authored background. Scale 2 is a request; the raster area cap reduced the actual sizes. All six finals used Linux draw.io Desktop **32.4.1**, resolved as `/usr/local/bin/drawio` on this host. Authored Helvetica and monospace did not change; Fontconfig matched Nimbus Sans Regular and DejaVu Sans Mono Book, not a per-glyph renderer measurement. Final exports succeeded serially after timeouts in the concurrent batch.
3. Display each **final PNG**, not a preview, with `<img style="display:block;width:820px;height:auto">` on a white page with zero margins, no zoom, DPR 1. Captures used one headless Chrome 158.0.8127.36 session (`agent-browser` 0.41.2, 820 × 600 viewport, light media); `agent-browser set viewport 820 600 1` then `agent-browser --screenshot-format png screenshot --full OUT.png` in that session. Full screenshots rounded up fractional image heights. Repeat with `filter:grayscale(1)` for the without-hue check. Neutral screenshot names are mapped above so the displays can be reproduced without including previews or screenshots as deliverables.
4. After the two records exist, check against the editable facts and repeat the native reopen/move check below. C2 results do not replace the at-width readings.

The 38/52 and 64/71 source and native PNG pairs were byte-identical. Pillow compared dimensions and complete decoded RGBA buffers: **5,962,131** native pixels equal for 38/52 and **5,949,420** for 64/71. The color and grayscale captures also matched byte-for-byte within each control pair (507,580 and 530,540 pixels per mode respectively). The equality is why the duplicate controls share the retained artifacts rather than adding four redundant files.

| Frame | Source SHA-256 | PNG SHA-256 |
| --- | --- | --- |
| 17 | `a3266564a8771877a071ae335bc1895ef29a614a3a9b8582a840b8c2bb98137c` | `a07cdfaa5d2736a783c03ae7dd27babc48a9ac3dfac0e774e65617c5b86fdb7a` |
| 26 | `3640f0f4dd9c9f258f9d3113c6e34f1cc21577072f08f8a04ab5c2364f941b5c` | `26995b566a0ceaee3312d5e9fef87cd2f4eed4ae541d36286cde103a9786d169` |
| 38 / 52 | `b3b5d7a5f7270be35f88b9663ec978e836f4694ea69ec815f43840c428e9d85e` | `91158d59ce4b3d371dc637ca61d4d9b24e70315b2e29caf630f71037b5571f07` |
| 64 / 71 | `20811ab6321a10f7b5ecff38fc16e0e22cda182990f711582161ce497e44361a` | `bc0b5a70bd02582047a2f9bf98d6f26df92bd1e55a14fcf7555605050d672ee8` |

## Native fidelity and C2 results

Each final PNG’s `mxGraphModel` `zTXt` chunk was independently decompressed and URI-decoded (see the [PNG extraction convention](../../tests/examples.test.ts)). PNG chunk CRCs passed; canonical XML matched the full source for all six, including page settings, effective IDs, containment, terminals, labels, styles, geometry and root motion. No unresolved references. Each has one uncompressed page; no other page exists to change. The orders motion spec remains 12 steps (10,360 ms before its hold) in both sources and both PNG payloads. Static review did not test playback; no motion artifact was regenerated for a rejected trial.

| Arm | Pages / vertices / edges | Complete / limit | Errors / warnings / observations | Throughs / crossings / overlaps / anchors | Weighted total | Unchecked or predicted route reports |
| --- | --- | --- | --- | --- | --- | --- |
| 17 | 1 / 24 / 12 | true / none | 0 / 0 / 1 | 0 / 0 / 0 / 0 | 0 | none |
| 26 | 1 / 24 / 12 | true / none | 0 / 0 / 1 | 0 / 0 / 0 / 0 | 0 | none |
| 38 | 1 / 28 / 2 | true / none | 0 / 0 / 0 | 0 / 0 / 0 / 0 | 0 | none |
| 52 | 1 / 28 / 2 | true / none | 0 / 0 / 0 | 0 / 0 / 0 / 0 | 0 | none |
| 64 | 1 / 31 / 7 | true / none | 0 / 0 / 0 | 0 / 0 / 0 / 0 | 0 | none |
| 71 | 1 / 31 / 7 | true / none | 0 / 0 / 0 | 0 / 0 / 0 / 0 | 0 | none |

The sole orders observation reports stored motion. All connectors have authored waypoints, so no missing-waypoint prediction was counted as a measured crossing. The within-fixture totals tie; zero counts do not guarantee that the renderer follows the geometry exactly or that the trace reads well.

**Native move check.** Stock `/usr/bin/drawio` Desktop 32.4.1 on a private Xvfb display opened the four unique `.drawio` and PNG pairs on disposable copies. X11 XTest input selected each target in the source; editable PNGs gave separate selection handles for the target and heading simultaneously. Drag the target, use **File → Save As** to a disposable `.drawio`, exit, and reopen from disk in a fresh Desktop process. No XML edit was used for the move. The four saved models retained all cell IDs and parents, all 33 source/target pairs, and all other vertex geometry. `drawio_validate` on each saved file was complete with zero errors, warnings and class counts. A native 820px-wide export of each disposable file was separately inspected for attachment; those previews are not evidence in place of the retained finals.

| Arms | Node / parent, local `(x, y)` before → after | Readback from the reopened render |
| --- | --- | --- |
| 17, 26 (separate moves) | `dlq` / `recovery`, `(100, 60)` → `(140, 80)` | The redrive line still leaves `fulfill-queue`, bends into the Recovery zone, and contacts the moved DLQ; it does not join the notification path. |
| 38 / 52 | `verify` / `use`, `(25, 245)` → `(20, 275)` | The line from terminal `start` adds a small jog and reaches the moved verification card, which remains connected down to `describe`. |
| 64 / 71 | `correct` / `quality`, `(250, 300)` → `(290, 295)` | The solid finding line still enters the moved correction card and the dashed return still goes to `validate`. |

## At-width contrast and without-hue read

Ratios below use the [WCAG sRGB relative luminance](https://www.w3.org/TR/WCAG22/#dfn-relative-luminance) and `(lighter + 0.05)/(darker + 0.05)` on flat authored colors. Reference thresholds: 4.5:1 for ordinary text, 3:1 for qualifying large text and essential graphics where applicable. These are not sampled antialiased edge pixels or a conformance claim; a higher ratio does not make tiny type or a thin line readable.

| Fixture | Foreground / adjacent fill and ratio (same on both arms) | Full grayscale read at 820 CSS px |
| --- | --- | --- |
| Installation | Trial helper/command `#64748B` on card `#FFFFFF` **4.76:1**; dark trial heading `#0F172A` on the same white **17.85:1**; white numeral on blue badge `#2563EB` **5.17:1**. | The trial title, card position, monospace command and settings line distinguish scope without color. The right-column terminal-to-verify arrow still reads downward. |
| How it works | Fallback detail `#64748B` on `#FFFFFF` **4.76:1**; dashed return `#8B5CF6` on quality fill `#FAF8FF` **4.02:1** and return-label text `#64748B` on its own white label background **4.76:1**; authoring arrow `#3B82F6` on `#F8FAFC` **3.52:1**. White marker numbers on authoring blue, quality purple and delivery green are **3.68:1**, **4.23:1**, and **2.54:1**, respectively. | The legend dots lose distinction but named bands, card titles, the dashed return and arrows carry the flow. The detached fallback note is still readable; the numbered dots, especially the delivery numeral, are not relied upon for the answer. |
| Orders | Redrive `#64748B` on canvas `#0B1220` **3.93:1** and on lane/recovery `#0F172A` **3.75:1**; label `#94A3B8` on its `#0B1220` background **7.30:1** and lane detail on `#0F172A` **6.96:1**; main fulfillment stroke `#60A5FA` on `#0F172A` **7.02:1**. | Both arms retain the named queues, rightward arrow with a short jog, thread through Recovery, and receive-limit label. The leftward worker path and outer notification path stay distinct. The muted line and small label still require attention. |

## Findings

Highest observed cost first. The presentation incident is separate from diagram findings; within readable images no task-critical fact was lost.

| Rank | Finding | Measured cost / before and after | Resolution |
| --- | --- | --- | --- |
| 1 | Incomplete image presentation, first journey pair | One image unreadable in that session; the same full PNG loaded for the evaluator and a fresh reader. Exact file and pixel equality rule out an arm-specific render defect. | Repeated both views for a fresh reader; both answerable. Preserve the unread result, not a claim about its cause. |
| 2 | Fallback discoverability, journey | Main flow did not give the answer. Each readable response used a separate bottom note; the link from unavailable vision to that note is implicit in both controls. No observed wrong route. | Accepted A1. |
| 3 | Redrive prominence and small condition label, orders | Both arms correct, with no wrong turn, through or clip. Both called the condition small but readable; the slight stroke gain did not fix that or make a new task answerable. No timed speedup measured. | Accepted A2; reject the trial. |
| 4 | Implied transition, installation | Both reads identified the exact command and settings effect. Both reported that the separate plain `pi` could look required, but neither took that turn; both relied on the scope note to skip it. | Accepted A3. |
| 5 | Secondary visual cues, journey | Thin dashed return and small muted label take attention; grayscale collapses legend-color distinctions and the smallest white marker numerals have low authored contrast, notably Delivery at 2.54:1. None prevented a trace, since names, placement, line pattern and direction still carried the facts. | Accepted A4. |

## Accepted

| ID | Why no change is warranted in this trial |
| --- | --- |
| A1 | The separate no-image note preserves the distinct CLI-unavailable case and gives the same usable fallback in both controls. This comparison does not fix or measure a different note placement. |
| A2 | Lower salience is not a wrong endpoint or a routing failure. Both weights supported the same answer and preserved the distinction from the primary fulfillment path; leave the original weight. |
| A3 | The trial card and scope note already answer the task without requiring a second invocation. Adding a cross-column connector would change the control and is not supported by an observed incorrect answer. |
| A4 | Numbered cards and labeled lanes, named endpoints and the dashed direction still work without hue. Treat the contrast and salience as limitations, not as evidence of accessibility conformance or a reason to restyle a control here. |

**Decision: reject the stroke-weight trial.** Keep all four [canonical orders files](../../example/README.md) unchanged and retain both native trial arms above. No persistent XML routing failure was named by the readings, so no alternate router or merge/export trial was triggered. The [existing native version gates and named-failure requirements](../../docs/decisions/diagram-readability.md#decision-outcome) remain in effect; no engine or version change follows from this comparison.
