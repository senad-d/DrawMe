# DrawMe Extension Reference

> Catalog of the commands and tools the DrawMe Pi extension provides, for any project or session that uses it.

DrawMe turns diagram requirements into editable `.drawio` sources and local PNG, SVG, PDF, or JPG exports, including verified standalone animated SVG. The extension provides commands that start guided workflows and tools for CLI detection, Mermaid conversion, XML layout, structural and animation validation, shape lookup, export, explanation, and file opening.

This document lists the extension's public surface: commands, tools, options, defaults, output behavior, and limitations. It is not a workflow guide — the `/drawme` command injects the full authoring workflow itself, and the registered tool descriptions carry the operational rules. The `.drawio` file is the source of truth; exports are derived artifacts. Relative tool and command paths resolve against the calling Pi session's working directory; absolute paths are used as supplied.

Always read the result text. These prefixes indicate failure even if the tool call returns normally: `Export failed:`, `Animate failed:`, `Fit canvas failed:`, `Mermaid conversion failed:`, `Layout failed:`, `Explain failed:`, and `Open failed:`. Validation returns diagnostics and flags incomplete reports separately.

## Functional availability

| Functionality | draw.io CLI required | draw.io 30.2.4 or newer required |
| --- | --- | --- |
| Write or edit uncompressed `.drawio` XML with normal file tools | No | No |
| `drawio_validate` | No | No |
| `drawio_fit_canvas` | No | No |
| `drawio_shapesearch` | No | No |
| `drawio_explain` | No | No |
| `drawio_open` | No CLI check; requires an OS file handler | No |
| `drawio_guide` | No | No |
| `drawio_export` | Yes | No |
| `drawio_animate` | Yes | No |
| `drawio_from_mermaid` | Yes | Yes |
| `drawio_layout` | Yes | Yes |

When the CLI is unavailable, you can still author, edit, validate, explain, and search for shapes. Skip conversion, layout, preview, and final export.

Mermaid conversion and ELK layout require draw.io **30.2.4 or newer**. Explicit `pageIndex` on export or animation requires **32.4.1 or newer**; omitting it leaves page selection to the renderer rather than sending an index. Ordinary exports without an explicit index do not require these feature versions.

On WSL, install a native Linux draw.io renderer inside WSL; using the Windows executable from WSL is not supported. On Linux, run Pi as an unprivileged user: DrawMe refuses to run draw.io as root rather than disabling the renderer sandbox. For headless Linux, install `xvfb-run` so discovery and rendering can run without a display.

## Commands

Commands are user-facing shortcuts. Use the model-callable tools when you need explicit options or structured results.

| Command | Functionality |
| --- | --- |
| `/drawme <description>` | Starts the autonomous [authoring workflow](../README.md#the-drawme-workflow): check, source-grounded planning where applicable, author, validate, gated multi-pass review, and final export when available. |
| `/drawme-check` | Displays the detected draw.io path, version, and whether Mermaid import and `--layout` are supported, or explains why the CLI is unavailable. |
| `/drawme-export <file> [png\|svg\|animated-svg\|pdf\|jpg]` | Performs a final export of an existing `.drawio`; format defaults to PNG. `animated-svg` verifies native connector flow or a portable native page sequence. For stored DrawMe motion, call [`drawio_animate`](#drawio_animate) with `input` and omit `steps` and `auto`. |

`/drawme` resolves the draw.io CLI and sends one follow-up with the status and the diagram-types, XML-authoring, style-presets, and (when conversion is supported) Mermaid references. Pi need not reread preloaded references; a failed preload still has a read fallback, and the troubleshooting reference stays on demand. Project source is not part of the preload.

For implementation requests, Pi reads the relevant source in Plan, records the evidence for each claim, and draws only what the source supports. If no useful subset is supported, the reply explains what is missing instead of creating an implementation diagram. Source read into Pi may enter the configured model's context. Conceptual requests use the supplied description without unrelated reads. An explicit view wins; otherwise the [purpose guide](../assets/references/diagram-types.md#choose-a-view) selects a composition by the reader's question.

With or without an attached preview, review compares implementation claims with the source before final export. If no validated version passes that check, Pi reports the limitation instead of delivering an implementation diagram. When no preview image is attached, structural review uses `drawio_validate`, `drawio_explain`, and the editable XML for facts the explanation omits. It flags facts that remain unverified and does not claim that pixels were inspected. The reply names key source locations and consequential gaps for implementation views.

`/drawme-export` intentionally exposes only the source path and format. Use `drawio_export` for output naming, dimensions, border, transparency, embedding, page selection, or animation mode. The command uses whitespace-separated arguments and is unsuitable for paths containing spaces.

## Tools

DrawMe registers eleven model-callable tools. On Pi versions with structured tool output, programmatic callers such as codemode receive JSON tool details with a `result` field: `success` for a completed call, `partial_success` for an explicitly incomplete report, or `error` for a returned failure receipt. Check the tool-specific fields as well: for example, a completed validation can report errors, and a completed CLI check can report `available: false`. Text and image output for model-facing calls is unchanged.

### `drawio_check`

Detects the draw.io desktop CLI, its version, and version-gated features.

This tool takes no arguments. All tools and commands share the same CLI discovery. To use a custom installation, set `DRAWME_DRAWIO_BINARY` to its absolute executable path in Pi's launch environment. DrawMe tries that path before the usual PATH and installation locations. Tool calls cannot choose an executable.

#### Result behavior

A successful result includes:

- `available: true`;
- resolved `binary` path or command;
- `version` and numeric `major` version;
- `supportsMermaid` and `supportsLayout` flags (both require 30.2.4 or newer).

An unavailable result includes `available: false` and recovery guidance, rather than claiming feature support. XML authoring can continue without the renderer.

#### Use

Call once at the start of any workflow that may use conversion, layout, preview, or export.

```text
drawio_check({})
```

---

### `drawio_export`

Exports an existing `.drawio` through the local draw.io desktop CLI.

#### Options

| Option | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `input` | string | Yes | — | Existing `.drawio` source path. |
| `format` | `png` \| `svg` \| `pdf` \| `jpg` | No | `png` | Output format. |
| `mode` | `preview` \| `final` | No | `final` | Selects inspection or deliverable defaults. |
| `output` | string | No | Derived beside input | Destination file, not a directory. A filename suffix, if supplied, must match the format (case-insensitive; `.jpeg` is accepted for JPG). |
| `scale` | number | No | `2` | Requested scale for final PNG/JPG when `width` is absent; DrawMe may lower it to meet the pixel budget. |
| `width` | positive integer | No | See below | Requested width in pixels. Overrides raster scale; SVG padding is added afterward. PDF uses the authored page size. There is no public `height` option. |
| `transparent` | boolean | No | `false` | Enables transparency for PNG only. |
| `border` | number | No | `40` | Outer margin; see format-specific sizing below. Use `0` for no added border. |
| `pageIndex` | positive integer | No | draw.io default | One-based page number. Must identify an existing page; explicit selection requires draw.io 32.4.1 or newer. |
| `embed` | boolean | No | Mode/format dependent | Controls embedding of editable diagram XML. |
| `animated` | boolean | No | `false` | Requires and verifies standalone animation. Valid only for final SVG; when format is omitted, animated mode defaults it to SVG. |

#### Mode and naming behavior

For an input named `name.drawio`:

| Export | Default output | Default sizing | Default embedded XML |
| --- | --- | --- | --- |
| Preview PNG | `name.preview.png` | At most 2000px on either axis | No |
| Final PNG | `name.drawio.png` | Scale 2, subject to budget | Yes |
| Final SVG | `name.svg` | Vector, with added margin | Yes |
| Verified animated SVG (`animated:true`) | `name.svg` | Vector, with added margin | Yes |
| Final PDF | `name.pdf` | Authored print page | Yes |
| Final JPG | `name.jpg` | Scale 2, subject to budget | No |

Additional behavior:

- Other preview formats use the same `.preview` suffix before the format extension. If the default preview path is already in use by a file the current preview does not own, choose an explicit `output`. An explicit `output` replaces the derived name, but it must not refer to the editable input, even through a link. DrawMe publishes new bytes only after rendering and verification succeed; a failed export leaves the existing destination intact.
- `animated:true` is valid only with `mode:"final"` and SVG. It rejects a static result instead of silently returning an ordinary SVG. Persistent `flowAnimation=1` connector motion is verified after draw.io renders it. Portable page-root visibility/opacity/fade/wait sequences are compiled into CSS inside the SVG and include a `prefers-reduced-motion` fallback that stops motion and reveals sequenced cells.
- Standalone page sequences support `opacity`, `show`, `hide`, `toggle`, `fadeIn`, `fadeOut`, `fadeTo`, `wait`, explicit cell/wildcard/exclusion selectors, loop control, and `immediate:true` parallel batches. Viewer-dependent wipe/pop, highlight, dynamic-flow, style, navigation, tag/layer, and link actions are rejected in animated SVG mode.
- **PNG/JPG:** The 6,000,000-pixel (6 megapixel) area budget includes the border. DrawMe may lower the requested scale or constrain explicit sizes while preserving aspect ratio, or refuse a result that cannot fit. An explicit raster `width` includes the border; without it, scaling applies to both the content and its margin in final exports. Raster previews ignore scale and fit within 2000px on **both** axes, including the border.
- **SVG:** The renderer sizes the borderless content first. The requested `width` is before padding; DrawMe then adds the margin on each side. The final width includes both margins and may reflect renderer rounding. SVGs keep their authored colors in dark-mode viewers.
- **PDF:** Exports use the authored print-page bounds, not a tight content crop. `width` and `scale` do not resize the print page.
- `transparent` has no effect outside PNG. Preview mode never embeds editable XML, even with `embed: true`. JPG cannot carry editable XML; a JPG request with `embed: true` fails.
- Final exports are text-only; final PNG, SVG, and PDF default to embedded/editable output. Only an otherwise valid PNG is eligible for repair of a missing or truncated IEND tail.

#### Preview attachments and cleanup

A PNG preview attaches an `image/png` block only when the published file is readable, matches the verified export, is unembedded and within the review limit, and the active model explicitly supports images. Text-only and unknown models get no image. A failed read or verification returns `Export failed:` as text, not an attachment claim. Read the result before attempting visual review; `details.imageAttached` says whether an image block is present.

Compare before and after only when the result reports a comparable prior attachment of the same source and page still in the model's context. A replaced file or a message in the transcript does not prove that the older image is available to the model. Without a comparable attachment, critique the fresh image against the written findings.

A successful preview or final export can retire older previews tracked for the same source, including previews of other pages and explicit preview paths. Tracking is process-local: DrawMe does not reconstruct it after restart. Cleanup leaves edited or replaced files and symlink destinations alone, and reports cleanup failures as warnings without invalidating the new export. Removal of a file does not erase its earlier image attachment from the transcript.

#### Use

```text
# Inspection preview (image attached when the current model can view images)
drawio_export({ "input": "architecture.drawio", "mode": "preview" })

# Editable final SVG
drawio_export({
  "input": "architecture.drawio",
  "format": "svg",
  "mode": "final"
})

# Verified standalone animated SVG (format defaults to SVG)
drawio_export({
  "input": "request-flow.drawio",
  "mode": "final",
  "animated": true
})

# A specific page with an unambiguous path
drawio_export({
  "input": "system.drawio",
  "format": "pdf",
  "mode": "final",
  "pageIndex": 2,
  "output": "system-page-2.pdf"
})
```

Use a distinct `output` for each format or page. Never present a preview artifact as the final deliverable when a final export was requested. During review, let the tool manage eligible tracked previews; do not promise that their paths will remain on disk.

---

### `drawio_animate`

Adds motion to an existing `.drawio` page and exports a verified standalone animated SVG, with an optional storyboard PNG. For a practical recipe, see [Motion with `drawio_animate`](../assets/references/xml-authoring.md#motion-with-drawio_animate).

#### Animation options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `input` | string | required | Existing `.drawio` source path. |
| `steps` | array | — | One to 200 ordered motion steps. Cannot be combined with `auto:true`. |
| `auto` | boolean | `false` | Generate and save steps from the selected page. Without `auto:true` or `steps`, reuse stored motion. |
| `loop` | boolean | `true` | Repeat the sequence. |
| `hold` | number | `1600` | Loop hold, 0–60,000 ms. |
| `loopFade` | number | `320` for enhanced motion | Reset fade, 0–60,000 ms. Set `0` for an immediate restart. Ignored for playback when `loop:false`. |
| `pageIndex` | positive integer | `1` | One-based page. Passing it explicitly requires draw.io 32.4.1 or newer. |
| `output` | string | `name.animated.svg` | SVG file. Use distinct outputs to keep animations of multiple pages. |
| `storyboard` | boolean | `true` | Render a persistent storyboard PNG. |

On stored replay, omitted loop controls inherit the stored values or their playback defaults. The tables below describe enhanced motion; see [Storage and compatibility](#storage-and-compatibility) for the legacy behavior.

| Step field | Applies to | Values and defaults |
| --- | --- | --- |
| `effect` | All | Required; see the effect table. |
| `cells` | Visual effects | Required nonempty array of page vertex or connector IDs, with no duplicates. Omit for `wait`. |
| `duration` | All | Finite (0, 60,000] ms for visual effects. Required for `wait`, which accepts 0–60,000 ms. Fractional values such as 0.5 ms are valid. |
| `delay` | All | Start offset in ms, −60,000 to 60,000; default `0`. |
| `stagger` | Consecutive cells | 0–60,000 ms; default `0`. A chained `travel` may not use nonzero stagger. |
| `parallel` | All but the first step | Boolean; default `false`. Anchor to the previous step's start instead of the latest end among all steps scheduled so far. |
| `direction` | `slideIn`, `slideOut` | `up` (default), `down`, `left`, or `right`. This is the direction of movement. |
| `distance` | `slideIn`, `slideOut` | 0–2048 px; default `32`. |
| `scale` | `popIn`, `popOut` | Greater than 0 through 1; default `0.6`. |
| `ease` | Visual effects | `linear`, `easeIn`, `easeOut`, or `easeInOut`. If omitted, use the effect's curve (including pop-in overshoot and enhanced travel's `easeInOut`). |
| `value` | `dim` | Opacity 0–1; default `0.25`. |
| `color` | `highlight`, `travel` | Hex (`#` plus 3, 4, 6, or 8 digits). Default: `#60A5FA` on a dark page background; `#2563EB` otherwise. |
| `glowRadius` | `highlight` | 0–64 px; default `12`. |
| `repeat` | `highlight` | Integer 1–16; default `1`. Repeats fit inside the step's duration. |
| `sustain` | `highlight` | Boolean; default `false`. Hold the last peak until `release`; if not released, keep the emphasis in the final state. |
| `route` | `travel` | `independent` (default) or `chain`. |
| `dots` | `travel` | Integer 1–8; default `1`. More than one requires exactly one independent connector. |

Numeric endpoints are inclusive except where stated. Supply effect-specific fields only with their listed effects.

| Effect | Targets | Default duration | Result |
| --- | --- | --- | --- |
| `fadeIn` | Hidden or dimmed cell | 600 ms | Restore visibility. |
| `fadeOut` | Visible cell | 500 ms | Fade out. |
| `dim` | Visible cell | 500 ms | Fade to `value`; use `fadeIn` to restore. |
| `popIn` / `popOut` | Hidden / visible cell | 550 ms | Fade while scaling in from / out to `scale`. |
| `slideIn` / `slideOut` | Hidden / visible cell | 650 ms | Fade while moving in / out, in `direction`. |
| `drawIn` / `erase` | Hidden / visible connector | 900 ms | Reveal the shaft, or retract it from target to source, preserving solid, dashed, or flowing strokes. |
| `highlight` | Visible cell | 1000 ms | Pulse emphasis; scale a shape or make the connector's stroke stand out. |
| `release` | Held cell | 300 ms | Remove the held highlight without changing the cell's opacity. |
| `travel` | Visible connector | 1400 ms | Move eased dots along the line, with a stroke-scaled radius, page-colored rim, and a pulse on arrival at a visible receiving shape. |
| `wait` | None | required | Pause without adding a storyboard candidate. |

#### Scheduling and validation

- A nonparallel step anchors at the latest end among all steps scheduled so far (0 for the first step). A parallel step stays in the same batch and anchors at the immediately preceding step's actual start. Add `delay` to the anchor, clamp to 0, then add `i × stagger` for zero-based cell index `i` (except on a chain, where the duration covers all the listed edges). A shorter overlapping step never cuts an earlier step short. For example, an 800 ms draw followed by a 500 ms entrance with `delay:-200` runs from 0 to 1100 ms before the loop hold: the entrance starts at 600 ms. Positive delay moves the start later.
- The sequence before the hold may be at most 300,000 ms. For enhanced loops the last `min(hold, loopFade)` ms of the hold reset animated differences to the initial state. The reset adds no time. A zero hold or zero fade disables the transition. `loop:false` plays once and freezes on the final state, ignoring the hold and fade.
- A cell whose first actual effect is an entrance starts hidden; other cells start in their authored state. A dimmed cell can `fadeIn`, but a fully visible cell cannot enter again. Exits need visible cells. Missing, authored-hidden, wrong-kind, and duplicate targets, overlapping effects that compete for a cell, invalid ancestor visibility at the scheduled time, and no effective visual change are errors. Touching time intervals may hand off, but offsets do not permit duplicate targets in one parallel batch.
- A chained `travel` uses one dot across at least two distinct, directed connectors in order, within one step duration. Each leg must arrive at the shape the next leg leaves. Follow source to target unless only the start arrow is present. Use independent travel for branches or for a train of dots on one edge. A held highlight can coexist with travel; release it before exiting, dimming to zero, or highlighting the same cell again. Releasing a cell without an active hold is an error.
- Enhanced `drawIn` masks the painted route rather than replacing its dash pattern. The source decoration appears at departure. The target decoration appears as the line approaches the target, and labels appear as the line passes their authored positions. `erase` reverses the reveal. Native moving dashes retain their own animation.

#### Storage and compatibility

Explicit `steps` and `auto:true` use enhanced motion. DrawMe stores it as the two-element JSON array `["drawmeMotion/2", {"steps":[...]}]` in the `drawmeMotion` attribute of the page root cell (wrapping `<mxCell id="0"/>` in a `UserObject` when needed). Malformed arrays are rejected. A stored direct object or an object with a `motion` wrapper still uses the original compiler. Extra object metadata such as `version:1` or `version:2`, on the wrapper or inside it, does not select the enhanced compiler. Legacy replay retains the original hard restart, linear dots with their fixed radius and white outline, and solid-only `drawIn` without `flowAnimation=1`.

Replaying stored motion without overrides does not write the source (`saved:false`). A replay with only `loop` or `hold` overrides keeps its storage generation. An explicit `loopFade` override can upgrade a valid legacy spec to enhanced motion; even `loopFade:0` selects enhanced playback in that case. Run `drawio_validate` after saving motion. An enabled native draw.io page sequence cannot coexist with DrawMe motion on the same page.

#### Generation, review, and outputs

- `auto:true` builds deterministic, editable steps from the selected page: title and containers before contents, peers staggered, directed flow built in dependency order, then travel along that flow. Cycles, branches, and disconnected parts use a stable page order. Associations can appear without traffic; notes and legends stay static. Empty or over-limit plans fail instead of silently omitting content. Auto results include concrete `generatedSteps` in text and details; `steps` in the receipt is still a count. Replaying a saved spec does not regenerate it after a layout change.
- `pacingWarnings` advise without failing the export, including when `storyboard:false`. The tool text reports measured warnings. Each warning in details has a `code`, `step` (one-based, or `null` for a loop-wide warning), `actualMs`, and `message`. Codes are `loop-long`, `entrance-duration`, `draw-duration`, `group-pause`, `peer-stagger`, and `loop-hold`. Once-only playback skips loop-length and hold warnings. See [Motion design](../assets/references/style-presets.md#motion-design) for the guidance behind them.
- The storyboard samples captioned actual times, not one frame per step. `storyboardFramesTotal` counts distinct candidate times; `storyboardFrames` counts the at most 12 selected tiles. Candidates include visual starts, midpoints, and ends, plus representative times for overlap, partial draw, and travel. Selection keeps the first and last visual times and prioritizes those special samples (at one quarter of the trip for the protected legacy travel sample). The last tile shows the final state before loop reset. Standalone waits add no candidates. `storyboard:false` skips storyboard sampling and rendering. Tiles are static estimates; unsupported curved or autorouted positions are marked playback-only, not drawn as if their geometry were known.
- Page 1 exported to the default `name.animated.svg` uses `name.storyboard.png`. Otherwise, DrawMe appends `.page-<index>.frames.png` to the full SVG path (for example, `story.v2.svg.page-2.frames.png`). The board is a persistent, unembedded final PNG. It stays on disk if either side exceeds 2000 px. Attachment requires a verified published PNG and an image-capable model, as for [preview attachments](#preview-attachments-and-cleanup). A failed read or verification returns `Animate failed:` without claiming an attachment.
- The standalone SVG embeds editable XML and needs no script for browser or `<img>` playback. Under `prefers-reduced-motion`, it shows the semantic final state, before the loop reset: exits stay hidden, held emphasis remains, and dots, arrival pulses, moving masks, and native flow stop. Verification checks the artifact, not perceived motion: open the SVG in a browser to check easing, continuity, and reset. Draw.io Desktop does not play DrawMe motion.
- The tool stages the rendered artifacts before saving motion or publishing them. Missing required cell groups or connector paths, invalid timing, and staging errors fail before publication. For enhanced motion, `travellingDots` counts physical dots and `drawnConnectors` counts distinct edges revealed or erased. The receipt's `version`, when present, is the draw.io renderer version, not the storage format.

#### Use

```text
# Generate on a working copy of the login example.
drawio_animate({ "input": "login-flow.drawio", "auto": true })

# Copy the returned generatedSteps into steps and edit them.
# This small replacement animates Browser, POST /login, and CDN.
drawio_animate({
  "input": "login-flow.drawio",
  "loopFade": 0,
  "steps": [
    { "effect": "popIn", "cells": ["4"], "delay": 150 },
    { "effect": "drawIn", "cells": ["10"], "duration": 800 },
    { "effect": "popIn", "cells": ["5"], "delay": -200 }
  ]
})

# Re-export without changing the saved steps.
drawio_animate({ "input": "login-flow.drawio" })
```

---

### `drawio_validate`

Structurally lints uncompressed `.drawio` XML without launching draw.io.

#### Options

| Option | Type | Required | Description |
| --- | --- | --- | --- |
| `input` | string | Yes | Path to the `.drawio` file. |

#### Checks

Errors include:

- duplicate cell IDs;
- vertices or edges reusing reserved root IDs `0` or `1`;
- references to missing parents;
- edge references to missing sources or targets;
- missing or invalid vertex geometry;
- missing edge geometry, or edge geometry without both `relative="1"` and `as="geometry"`;
- malformed page-animation JSON, dangling/non-animatable animation cell references, invalid opacity/timing values, and invalid connector flow controls.

Actionable warnings include:

- non-positive vertex dimensions and negative vertex positions;
- overlapping sibling leaf vertices;
- visible children extending outside parent containers (relative ports and edge labels are excluded);
- content outside finite page boundaries or below the 20px minimum outer margin;
- a canvas conservatively detected as substantially larger than its visible content;
- very small explicit label fonts and long labels in narrow nodes without wrapping;
- explicitly waypointed edges routed through unrelated vertices or crossing one another;
- pinned source exits or target entries that face away from their adjacent waypoint, or their peer on an auto-route;
- edge labels likely overlapping shapes or sitting directly on their own connector;
- auto-routed edges whose missing waypoints prevent deterministic route checks;
- compressed pages that cannot be inspected;
- legacy animation text, page effects, or selector types that cannot be represented in standalone animated SVG.

Informational observations identify checks intentionally skipped for infinite canvases or omitted/invalid page dimensions. They also identify auto-routed edges whose direct connection line pierces an unrelated shape so the rendered route can receive focused preview review. All normal-page diagnostics are page-specific. Content bounds account for nested container offsets, visible nodes/containers, explicit waypoints, and separately sized edge labels on resolvable explicit routes where practical.

A complete report includes a readability score in the result text and details:

- route through vertex: 20 points;
- edge crossing: 10 points;
- overlap: 5 points;
- anchor facing away from its next route direction: 8 points.

Lower is better, but scores are meaningful only when comparing layout variants of the same graph. Canvas, containment, typography, and predicted auto-route observations do not affect the score. The text result separately reports error, unresolved-warning, and observation counts.

#### Use

Fix every error and rerun validation. Fix each warning or record an explicit reviewed-and-acceptable reason before final export. Informational observations do not require correction.

`Validation incomplete` (`complete: false` in details) is not a clean result, even if few findings were reported. Resolve the read or parse problem or address the reported limit (for example, split a large diagram), then validate again.

```text
drawio_validate({ "input": "architecture.drawio" })
```

Validation is structural rather than rendered. Its static typography checks are deliberately conservative: it cannot guarantee label fit, correct semantic content, valid rendering of a guessed shape, color contrast, visual balance, or clear auto-routed edges. It does not replace preview inspection when the current model can view images.

---

### `drawio_fit_canvas`

Resizes each page's canvas to its visible content plus an outer margin, without launching draw.io.

#### Options

| Option | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `input` | string | Yes | — | Path to the `.drawio` file. |
| `margin` | number | No | `40` | Outer margin in px between content and page edge. |
| `output` | string | No | Overwrites `input` | Destination path. |

#### Behavior

Per page:

- computes the visible content bounding box (nested containers, explicit edge waypoints, and separately sized edge labels included);
- sets `pageWidth`/`pageHeight` to the content size plus twice the margin, honoring `pageScale`;
- shifts top-level content (absolute vertices, edge waypoints, floating edge endpoints) so the content origin lands exactly at the margin — children of containers and relative geometry move with their parents and are untouched;
- grows cramped pages and tightens oversized ones; element sizes and relative positions never change;
- skips compressed pages, intentional infinite canvases (`page="0"`), and pages without measurable content;
- reports old → new dimensions and any applied shift per page.

The result is a source edit: validate afterwards and re-export previews. Use it whenever content overflows the page, margins fall below the minimum, the canvas has excessive empty space, or elements need more room — spread elements apart and refit the canvas instead of shrinking content.

```text
drawio_fit_canvas({ "input": "architecture.drawio" })
drawio_fit_canvas({ "input": "architecture.drawio", "margin": 60 })
```

---

### `drawio_from_mermaid`

Converts Mermaid into an automatically laid-out, editable native `.drawio`. Requires draw.io 30.2.4 or newer.

#### Options

| Option | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `mermaid` | string | One of `mermaid`/`input` | — | Inline Mermaid text. A temporary `.mmd` is removed after conversion. |
| `input` | string | One of `mermaid`/`input` | — | Existing `.mmd` source path. |
| `output` | string | No | See below | Destination `.drawio` path. |

Output defaults:

- file input: same directory and stem with `.drawio`;
- inline Mermaid: `diagram.drawio` in the Pi session's working directory.

Provide exactly one nonblank source: `mermaid` or `input`. Supplying neither or both is a pre-conversion error. Normally provide `output` explicitly to avoid ambiguous names or accidental replacement.

#### Best use

Use for standard structure-first diagrams without precise draw.io styling requirements, including:

- flowcharts;
- sequence diagrams;
- class diagrams;
- state diagrams;
- ER diagrams;
- gantt charts;
- mind maps.

Do not choose Mermaid conversion when it cannot preserve the chosen composition or when the requested artifact needs official vendor icons, exact UML/BPMN styles, custom containers or swimlanes, precise coordinates, explicit edge waypoints, or multi-page drill-down behavior.

The conversion already lays out the graph. Never run `drawio_layout` afterward.

```text
drawio_from_mermaid({
  "mermaid": "flowchart LR\n  A[Client] --> B[API]\n  B --> C[(Database)]",
  "output": "request-flow.drawio"
})
```

The converted `.drawio` has a finite canvas. Fit it to the content with `drawio_fit_canvas`, then validate, preview, and export it like any other source.

---

### `drawio_layout`

Repositions nodes and routes edges on the first page of an XML-authored `.drawio` using a safe ELK preset. It preserves the authored page display settings and leaves other pages unchanged. Requires draw.io 30.2.4 or newer.

#### Options

| Option | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `input` | string | Yes | — | Existing `.drawio` source. |
| `preset` | layout preset | Yes | — | One of the six allowlisted values below. |
| `output` | string | No | `<name>.layout.drawio` | Destination path beside the input. May equal `input` for intentional in-place layout. |

#### Presets

| Preset | Functionality |
| --- | --- |
| `verticalFlow` | Layered top-to-bottom process or pipeline layout. |
| `horizontalFlow` | Layered left-to-right process or pipeline layout. |
| `verticalTree` | Top-to-bottom hierarchy or org-chart layout. |
| `horizontalTree` | Left-to-right hierarchy layout. |
| `radialTree` | Tree arranged around a center. |
| `organic` | Force-directed network or mind-map-like layout. |

Use this tool for large or graph-heavy hand-authored XML when repositioning preserves the chosen composition. Do not use it to reposition sequence lifelines or message rows. Unknown presets are rejected because unsupported values can open a modal dialog and hang a headless process.

```text
drawio_layout({
  "input": "services-rough.drawio",
  "preset": "horizontalFlow",
  "output": "services.drawio"
})
```

After layout, treat the returned output path as the current source and validate it again. Do not apply this tool to Mermaid-converted diagrams.

---

### `drawio_shapesearch`

Searches a bundled local index of more than 10,000 official draw.io shapes.

#### Options

| Option | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `query` | string | Yes | — | Shape keywords such as `aws lambda`, `uml actor`, `bpmn timer event`, or `k8s pod`. |
| `limit` | nonnegative integer | No | `10` | Maximum number of ranked results; `0` returns none. |

Each result contains:

- official shape title;
- exact draw.io `style=` string;
- recommended width and height.

Copy the selected style exactly and start with the returned dimensions. If the top result is not correct, search again with more specific vendor, notation, and component terms. The index contains official draw.io library shapes; it does not retrieve third-party logos.

```text
drawio_shapesearch({ "query": "aws lambda", "limit": 5 })
drawio_shapesearch({ "query": "bpmn exclusive gateway" })
```

---

### `drawio_explain`

Reads a `.drawio` and returns a structured Markdown description without launching draw.io.

#### Options

| Option | Type | Required | Description |
| --- | --- | --- | --- |
| `input` | string | Yes | Path to the `.drawio` file. |

The result:

- lists leaf components;
- groups components by named container;
- lists relations between existing endpoints, using an ID fallback for unlabeled endpoints;
- uses edge labels as relation verbs;
- produces a separate section for each page.

Use it to understand an existing diagram before editing, verify high-level structure, or create documentation text. It returns Markdown in the tool result but does not create a Markdown file.

Compressed pages cannot be explained.

```text
drawio_explain({ "input": "current-architecture.drawio" })
```

Explanation is a structural summary, not a validator and not a visual renderer.

---

### `drawio_open`

Opens a local diagram or export with the operating system's default application.

#### Options

| Option | Type | Required | Description |
| --- | --- | --- | --- |
| `path` | string | Yes | File to open. The resolved target must be a regular file with a `.drawio`, `.png`, `.svg`, `.pdf`, `.jpg`, or `.jpeg` extension (case-insensitive). |

Platform behavior:

- macOS: `open`;
- Windows: the system file-association helper, without `cmd.exe`;
- Linux: `/usr/bin/xdg-open` (requires the system `xdg-utils` package; does not look up the launcher on `PATH`).

Use it when the user requests desktop review or accepts an offer to fine-tune the source manually. Opening a document is a user-visible side effect.

```text
drawio_open({ "path": "architecture.drawio" })
```

---

### `drawio_guide`

Returns the packaged authoring guides as Markdown, the same files `/drawme` pre-loads. Use it when a run starts without `/drawme`, such as an agent given its task by another program.

#### Options

| Option | Type | Required | Description |
| --- | --- | --- | --- |
| `topics` | string[] | Yes | One or more of `diagram-types`, `xml-authoring`, `style-presets`, `mermaid-authoring`, `troubleshooting`. Repeated topics are returned once. |

Each guide starts with a `# Guide: <topic>` heading. A guide that cannot be read is reported in its section as `Guide failed:` with the path.

```text
drawio_guide({ "topics": ["diagram-types", "xml-authoring", "style-presets"] })
```

## Authoring-mode selection

| Requirement | Recommended path |
| --- | --- |
| Standard diagram with no custom styling, Mermaid support, and a composition conversion can preserve | Mermaid → `drawio_from_mermaid`. |
| Precise placement or routing, custom notation or containers, vendor icons, or multi-page output | Hand-authored uncompressed XML; use `drawio_shapesearch` if needed. |
| Large hand-authored graph and layout support, where repositioning preserves the composition | Rough XML → `drawio_layout`. |
| CLI unavailable or missing conversion/layout support | Hand-authored XML; validation and shape search remain available. |
| Existing diagram must be understood | `drawio_explain`, then inspect the source XML. |
| Existing diagram only needs validation | `drawio_validate`; no CLI check is necessary. |
| Existing diagram only needs export | `drawio_check` → `drawio_export`; do not rebuild it. |
| Diagram needs continuous or timed motion | Validate and review a static PNG. Use `drawio_animate` for typed DrawMe motion or `drawio_export` with `animated:true` for native connector flow or a portable native page sequence. |

DrawMe does not expose a single natural-language-to-file tool. Author or edit Mermaid/XML with normal file tools, then use DrawMe for conversion, layout, validation, rendering, explanation, or opening.

## Output and editability semantics

- `.drawio` is always the canonical editable source.
- Final PNG, SVG, and PDF embed XML by default and can be reopened in draw.io where supported.
- Verified animated SVG uses SVG/CSS motion rather than draw.io's network-loaded HTML viewer. Connector flow is rendered by draw.io; portable page sequences are compiled after export. If verification reports an unresolved local image dependency, re-embed the image in draw.io and export again. A static PNG fallback is recommended for viewers that sanitize SVG animation.
- JPG cannot embed XML.
- Preview PNG is intentionally unembedded. See [Preview attachments and cleanup](#preview-attachments-and-cleanup) for when its image is attached or its file is retired.
- A final embedded PNG normally uses the `.drawio.png` double extension.
- Multi-page exports should use `pageIndex` and explicit unique output names.
- `drawio_explain` returns Markdown as text; it does not write a documentation file.
- `drawio_layout` creates a sibling `.layout.drawio` unless `output` is supplied.
- Inline Mermaid conversion creates `diagram.drawio` in the Pi session's working directory unless `output` is supplied.

## Functional limitations

- Validation cannot inspect compressed pages.
- Explanation cannot describe compressed pages.
- Deterministic validation cannot replace visual inspection; rendered clipping, wrapping, contrast, and automatic routes can only be judged from the preview image. When the current model cannot view images, these remain unverified and must be reported as such.
- Deterministic route-through and crossing checks apply to explicit waypoint routes. An unchecked auto-route warning means validation could not inspect the rendered route, not that it found a crossing. A direct-path obstruction observation is a hint for preview review, not proof of the rendered route.
- Shape search covers bundled official draw.io shapes, not arbitrary third-party logos.
- Mermaid conversion cannot express all draw.io styles, containers, routing, or multi-page behavior.
- ELK layout accepts only the six registered presets; arbitrary JSON layouts are not exposed.
- Standalone animated SVG requires an uncompressed `.drawio` source and intentionally supports a portable subset of native page effects. It does not compile wipe/pop, highlight, dynamic-flow, style, navigation, tags/layers, links, or custom actions. Use persistent connector flow or visibility/opacity/fade/wait sequences.
- SVG hosts may sanitize styles or display only a static frame; retain the `.drawio` source and provide a PNG fallback when compatibility matters.
- Animation preview is structural: the attached review PNG is static. Final animated export verifies generated animation markup but does not attach temporal playback to the model for visual review.
- The extension does not expose GIF/video rendering, HTML viewers, XML compression/decompression, Python generators, or arbitrary draw.io CLI arguments.

## Authoring references

Use these packaged references when additional notation or XML detail is needed:

- [`../assets/references/xml-authoring.md`](../assets/references/xml-authoring.md) — XML cells, containers, edges, palette, and spacing;
- [`../assets/references/diagram-types.md`](../assets/references/diagram-types.md) — purpose selector, composition and review recipes, and notation-specific shapes;
- [`../assets/references/mermaid-authoring.md`](../assets/references/mermaid-authoring.md) — Mermaid syntax and conversion guidance;
- [`../assets/references/troubleshooting.md`](../assets/references/troubleshooting.md) — rendering and platform failure patterns.

Use the registered DrawMe tools and options documented here rather than invoking the draw.io CLI directly.
