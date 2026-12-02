# Authoring .drawio XML

Read this **before hand-writing any `.drawio` XML** (workflow step 3). Skip it when `drawio_from_mermaid` creates the source for you.


### File skeleton

```xml
<?xml version="1.0" encoding="UTF-8"?>
<mxfile host="drawio" version="26.0.0">
  <diagram name="Page-1">
    <mxGraphModel grid="1" gridSize="10" page="1" pageScale="1" pageWidth="1200" pageHeight="800">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
        <!-- user shapes start at id="2" -->
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
```

**Rules:**
- `id="0"` and `id="1"` are required root cells — never omit them
- User shapes start at `id="2"` and increment sequentially
- All shapes have `parent="1"` (unless inside a container — then use container's id)
- All text uses `html=1` in style for proper rendering
- **Never use `--` inside XML comments** — it's illegal per XML spec and causes parse errors
- Escape special characters in attribute values: `&amp;`, `&lt;`, `&gt;`, `&quot;`
- **Multi-line text in labels:** use `&#xa;` for line breaks inside `value` attributes (not literal `\n`). Example: `value="Line 1&#xa;Line 2"`
- Keep `page="1"` and `pageScale="1"` for a normal finite page, and resize `pageWidth`/`pageHeight` to the finished content. Use `page="0"` only when the user explicitly wants an infinite/non-page canvas; deterministic page-boundary, outer-margin, and empty-space checks are then intentionally skipped.
- If `pageWidth` or `pageHeight` is omitted, DrawMe still validates cells and containment but records that page-boundary, outer-margin, and empty-space checks were skipped. Prefer explicit dimensions for deliverables.

### Canvas sizing and content bounds

The page follows from the layout, never the reverse: size text boxes for their rendered lines and padding, leave room for connectors and their labels, then run `drawio_fit_canvas` to resize `pageWidth`/`pageHeight` to the visible content plus a margin (default 40px) and shift content to the margin origin. Run it again after every move, resize, container change, layout pass, legend addition, or waypoint edit, and treat each run as a source edit to validate.

When elements overlap or cannot fit, do not shrink or cram them to preserve the current page: move them apart with proper spacing and refit the canvas so the page grows around them. The reverse problem — a page much larger than content — creates unreadable full-diagram previews and an excessive-empty-space warning; the same fit run tightens it.

Background for manual sizing (what the fit computes): visible top-level vertex/container rectangles as `(x, y, x + width, y + height)` with ancestor container offsets added for nested children, expanded by separately sized edge labels and explicit waypoints; content shifted so minimum `x`/`y` sit at the margin (DrawMe warns below the **20px minimum**); `pageWidth`/`pageHeight` set to the bounds plus the margin on each side. Automatic edge routes still need preview inspection, and invisible helpers or intentional relative border ports never count as page-extending content.

### Typography, padding, and labels

- Default to **14px for body/node labels** and **12px for connector labels** — set `fontSize=14;` on nodes and `fontSize=12;` on connectors instead of relying on draw.io's smaller default. Headings and title/hub nodes usually need 16–18px. Compact border ports and notation-mandated annotations may use 9–10px when their short labels remain legible; record the exception during review.
- Add `whiteSpace=wrap;html=1;` to labeled nodes. Use about 10–16px visual padding (`spacing=10;` or directional spacing) between text and shape borders.
- Size a node for the rendered lines, not only character count. A conservative height is `line count × (fontSize × 1.25) + top/bottom padding`; allow additional room for container title bands and icon shapes.
- Estimate width from the longest line (`characters × fontSize × 0.6 + left/right padding`), then verify by preview. Keep boxes visually snug: for a short label, prefer the estimated width plus about 24px total padding over a large reused default. Preserve intentional uniform sizing among peer nodes when it improves alignment. Insert deliberate `&#xa;` breaks for long labels rather than forcing a very wide node.
- Prefer two or three concise lines. If a label remains long, enlarge the node, shorten the wording without changing meaning, or split details into a note/legend. Never reduce important body text merely to fit existing geometry.
- Read the full view at the intended delivery width. A larger preview or zoom can locate a problem but cannot prove the label reads at that width. If it does not, grow the text box where needed, simplify the layout, tighten excess canvas, or split the view into pages. If the intended width was not inspected, report it as unverified. For contrast and role cues, see [Applying a theme](style-presets.md#applying-a-theme).

### Fix recipes: visual defect → source edit

Trace the connection from its source to the arrowhead and read its action or condition. Identify the specific cells and the point where the reader loses the path. When the endpoints are already in good places, separate parallel paths, adjust waypoints, or move the label before moving the nodes. Keep unaffected elements still. Apply the smallest matching fix, then validate, re-export, and check the same trace at the intended width:

| Visual defect (seen in the preview) | Fix |
|-------------------------------------|-----|
| Two shapes (or their labels) touch or overlap | Move the shapes apart per the spacing table, then `drawio_fit_canvas` — never shrink content |
| Label text touches or crosses its own shape border | Enlarge the node per the sizing formulas above, add `spacing=10;`, or insert `&#xa;` breaks |
| Label text clipped / cut off mid-word | Same as above — the node is too small for the rendered lines |
| Edge label struck through by its own line, or hugging it | Lift the label off the line with an offset in the edge's label geometry (example below); use a `labelBackgroundColor` matching the actual themed surface behind it |
| Edge label overlaps another edge, label, or shape | Slide it along the edge (geometry `x` between `-1` and `1`) toward a clear stretch, plus the offset/background above |
| Any text with a line running underneath it | Reroute the edge around the text with waypoints, or move the label — text over lines is never acceptable |
| Arrowhead buried in a bend or hidden by a shape | Keep the final segment before the target ≥20px: move the last waypoint or increase spacing |
| Edge passes through a shape it does not connect | Add waypoints around it: a traceable bend is better than a straight line through an unrelated box. Move the shape only if there is no clear corridor |
| Two edges stacked on the same path | Spread their entry/exit points along the facing sides (see the distribution table below); give each path its own waypoints if spreading the anchors alone does not separate them |
| Edge detours or makes needless 90° bends | Re-pin its exit/entry to the side facing the peer (see the facing table below); add waypoints only if a shape still blocks the corridor |
| Box has excessive empty side margins | Tighten it using the label-width estimate while preserving deliberate uniform sizing among peer nodes, then `drawio_fit_canvas` |
| Icon shape's label overlaps the icon artwork | Move the label outside: `verticalLabelPosition=bottom;verticalAlign=top;` and match any label background to the actual themed surface |
| Content touching a page edge, uneven margins, or big empty areas | Re-space the elements if needed, then run `drawio_fit_canvas` |

**Positioning an edge label** — the edge's own label is placed by its geometry: `x` runs along the edge from `-1` (source) through `0` (center) to `1` (target), and an `<mxPoint as="offset">` shifts it in page pixels (negative `y` = up). This example uses a white Light surface; substitute the actual surface color:

```xml
<mxCell id="e2" value="HTTP/REST" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;labelBackgroundColor=#ffffff;" edge="1" parent="1" source="2" target="3">
  <mxGeometry x="-0.25" relative="1" as="geometry">
    <mxPoint as="offset" x="0" y="-12" />
  </mxGeometry>
</mxCell>
```

### Shape types (vertex)

| Style keyword | Use for |
|--------------|---------|
| `rounded=0` | plain rectangle (default) |
| `rounded=1` | rounded rectangle — services, modules |
| `ellipse;` | circles/ovals — start/end, databases |
| `rhombus;` | diamond — decision points |
| `shape=mxgraph.aws4.resourceIcon;` | AWS icons |
| `shape=cylinder3;` | cylinder — databases |
| `swimlane;` | group/container with title bar |

For **vendor/branded icons** (AWS/Azure/GCP/Cisco/Kubernetes) and any non-trivial shape, don't guess the `shape=mxgraph.*` name — a wrong name renders as a blank box. Call `drawio_shapesearch` with specific vendor and component keywords, then copy the returned official style and recommended dimensions. If the bundled index has no suitable logo, use a clearly labeled standard shape or ask the user for an image asset.

### Required properties

The examples use Light theme colors; swap in the active theme's colors.

```xml
<!-- Rectangle / rounded box -->
<mxCell id="2" value="Label" style="rounded=1;absoluteArcSize=1;arcSize=12;whiteSpace=wrap;html=1;strokeWidth=1.5;fillColor=#FFFFFF;strokeColor=#CBD5E1;fontColor=#0F172A;" vertex="1" parent="1">
  <mxGeometry x="100" y="100" width="160" height="60" as="geometry" />
</mxCell>

<!-- Cylinder (database) -->
<mxCell id="3" value="DB" style="shape=cylinder3;whiteSpace=wrap;html=1;strokeWidth=1.5;fillColor=#FFFFFF;strokeColor=#CBD5E1;fontColor=#0F172A;" vertex="1" parent="1">
  <mxGeometry x="350" y="100" width="120" height="80" as="geometry" />
</mxCell>

<!-- Diamond (decision) -->
<mxCell id="4" value="Check?" style="rhombus;whiteSpace=wrap;html=1;strokeWidth=1.5;fillColor=#EFF6FF;strokeColor=#2563EB;fontColor=#1E3A8A;" vertex="1" parent="1">
  <mxGeometry x="100" y="220" width="160" height="80" as="geometry" />
</mxCell>
```

### Containers and groups

For architecture diagrams with nested elements, use draw.io's parent-child containment — do **not** just place shapes on top of larger shapes.

| Type | Style | When to use |
|------|-------|-------------|
| **Group** (invisible) | `group;pointerEvents=0;` | No visual border needed, container has no connections |
| **Swimlane** (titled) | `swimlane;startSize=30;` | Container needs a visible title bar, or container itself has connections |
| **Custom container** | Add `container=1;pointerEvents=0;` to any shape | Any shape acting as a container without its own connections |

**Key rules:**
- Add `pointerEvents=0;` to container styles that should not capture connections between children
- Children set `parent="containerId"` and use coordinates **relative to the container**

```xml
<!-- Swimlane container -->
<mxCell id="svc1" value="User Service" style="swimlane;startSize=30;fillColor=#dae8fc;strokeColor=#6c8ebf;" vertex="1" parent="1">
  <mxGeometry x="100" y="100" width="300" height="200" as="geometry"/>
</mxCell>
<!-- Child inside container — coordinates relative to parent -->
<mxCell id="api1" value="REST API" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="svc1">
  <mxGeometry x="20" y="40" width="120" height="60" as="geometry"/>
</mxCell>
<mxCell id="db1" value="Database" style="shape=cylinder3;whiteSpace=wrap;html=1;" vertex="1" parent="svc1">
  <mxGeometry x="160" y="40" width="120" height="60" as="geometry"/>
</mxCell>
```

### Connector (edge)

**CRITICAL:** Every edge `mxCell` must contain a `<mxGeometry relative="1" as="geometry" />` child element. Self-closing edge cells (`<mxCell ... edge="1" ... />`) are **invalid** and will not render. Always use the expanded form.

```xml
<!-- Directed arrow — always include rounded, orthogonalLoop, jettySize for clean routing -->
<mxCell id="10" value="" style="edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;" edge="1" parent="1" source="2" target="3">
  <mxGeometry relative="1" as="geometry" />
</mxCell>

<!-- Arrow with label + explicit entry/exit points to control direction -->
<mxCell id="11" value="HTTP/REST" style="edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;exitX=0.5;exitY=1;exitDx=0;exitDy=0;entryX=0.5;entryY=0;entryDx=0;entryDy=0;" edge="1" parent="1" source="2" target="4">
  <mxGeometry relative="1" as="geometry" />
</mxCell>

<!-- Arrow with waypoints — use when edge must route around other shapes -->
<mxCell id="12" value="" style="edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;" edge="1" parent="1" source="3" target="5">
  <mxGeometry relative="1" as="geometry">
    <Array as="points">
      <mxPoint x="500" y="50" />
    </Array>
  </mxGeometry>
</mxCell>
```

**Edge style rules:**
- **Animated connectors:** add `flowAnimation=1;` to an edge style to show moving dashes from source to target. Optional controls are `flowAnimationDuration=500;` (positive milliseconds; larger is slower), `flowAnimationTimingFunction=linear;` (`linear`, `ease`, `ease-in`, `ease-out`, or `ease-in-out`), and `flowAnimationDirection=normal;` (`normal`, `reverse`, `alternate`, or `alternate-reverse`). Example: `style="edgeStyle=orthogonalEdgeStyle;flowAnimation=1;flowAnimationDuration=1200;flowAnimationDirection=normal;rounded=1;..."`. A verified animated SVG preserves this motion; PNG/PDF/JPG remain static.
- For ordinary orthogonal edges, include `rounded=1;orthogonalLoop=1;jettySize=auto`. These settings do not guarantee an unobstructed route; trace the rendered edge.
- Pin `exitX/exitY/entryX/entryY` on every edge when a node has 2+ connections. Pick the side facing each peer and spread that side's edges over evenly spaced slots so they do not stack or cross at the boundary.
- Add `<Array as="points">` waypoints when an edge must detour around an intermediate shape
- **Leave room for arrowheads:** the final straight segment between the last bend and the target shape must be ≥20px long. If too short, the arrowhead overlaps the bend and looks broken. Fix by increasing node spacing or adding explicit waypoints
- **Manual routing:** if crossings persist after preview and local repairs, offer to open the `.drawio` in draw.io Desktop. Editor routing features are not `drawio_layout` presets; see the native comparison limits under [Layout tips](#layout-tips).

### Motion with `drawio_animate`

Use `drawio_animate` for any animation beyond continuous connector flow. Author and review the static diagram first, then pass ordered steps that reference cell ids:

| Effect | Targets | Result |
|--------|---------|--------|
| `fadeIn` / `fadeOut` | any cell | Fade to fully visible / hidden (fadeIn also restores a dimmed cell) |
| `dim` | any cell | Fade to `value` (default 0.25) to push it into the background |
| `popIn` | hidden cell | Scale up from 60% with a slight overshoot while fading in |
| `slideIn` | hidden cell | Move 32px in `direction` (default `up`) while fading in |
| `drawIn` | hidden solid connector | Draw the line from source to target, then show its arrowhead and label |
| `highlight` | visible cell | Brief glow (and a 4% scale on shapes) in `color` |
| `travel` | visible connector | A dot runs along the connector in `color` |
| `wait` | none | Pause for `duration` ms |

- Steps run one after another; `parallel: true` starts a step with the previous one in the same batch. `stagger` offsets consecutive cells of one step for a cascade.
- Use at most 200 steps. `hold`, `stagger`, and wait duration accept 0–60,000 ms; timed visual effects accept greater than 0 through 60,000 ms (0.5 ms is valid). The pre-hold timeline may be at most 300,000 ms.
- A cell whose first effect is an entrance (`fadeIn`, `popIn`, `slideIn`, `drawIn`) starts hidden. Other cells start in their authored state. A dimmed visible cell can `fadeIn` to full opacity, but a fully visible cell cannot enter again.
- `drawIn` needs a solid connector without `flowAnimation=1`; use `fadeIn` for dashed or flowing connectors.
- `loop` (default true) repeats the sequence after `hold` ms (default 1600) on the final state.
- The tool stores the steps on the page root cell (`drawmeMotion`), so a later call without `steps` re-exports the same motion after layout edits. `drawio_validate` checks the stored steps against the page.
- The storyboard samples at most 12 captioned visual batch ends evenly, keeping the first and last. Parallel steps share a frame; wait-only batches consume time but add no frame. Use it to check order and visibility, not easing or dot movement.
- Page 1 exported to the default `<name>.animated.svg` gets `<name>.storyboard.png`. Otherwise, append `.page-<index>.frames.png` to the full SVG output path. Use distinct SVG outputs to keep animations of multiple pages. A valid storyboard remains on disk even if it is too large to attach for review.
- The motion plays in browsers and wherever the SVG is shown as an image (for example a README). draw.io itself does not play it.

Example: reveal a three-hop flow, run traffic through it, then focus on the service.

```json
{ "steps": [
  { "effect": "fadeIn", "cells": ["title", "subtitle"], "stagger": 150 },
  { "effect": "popIn", "cells": ["client"] },
  { "effect": "drawIn", "cells": ["e1"] },
  { "effect": "popIn", "cells": ["api"] },
  { "effect": "drawIn", "cells": ["e2"] },
  { "effect": "slideIn", "cells": ["db", "queue"], "direction": "left", "stagger": 120 },
  { "effect": "wait", "duration": 400 },
  { "effect": "travel", "cells": ["e1"], "duration": 900 },
  { "effect": "travel", "cells": ["e2"], "duration": 900 },
  { "effect": "highlight", "cells": ["api"] }
] }
```

### Timed page animation in standalone SVG

Use this native draw.io sequence only when draw.io's own viewer must play the animation; otherwise prefer `drawio_animate`. A page cannot carry both.

Use a page sequence when elements should appear, disappear, or fade in a defined order. The sequence is native draw.io animation JSON stored on a `UserObject` that wraps root cell `0`. Replace the normal `<mxCell id="0" />` with the wrapper — never include both:

```xml
<UserObject label="" id="0" animation="{&quot;animation&quot;:{&quot;loop&quot;:true,&quot;steps&quot;:[{&quot;opacity&quot;:{&quot;cells&quot;:[&quot;service&quot;,&quot;edge-1&quot;],&quot;value&quot;:0}},{&quot;fadeIn&quot;:{&quot;cells&quot;:[&quot;service&quot;],&quot;delay&quot;:500}},{&quot;wait&quot;:300},{&quot;fadeIn&quot;:{&quot;cells&quot;:[&quot;edge-1&quot;],&quot;delay&quot;:500}}]}}">
  <mxCell />
</UserObject>
<mxCell id="1" parent="0" />
```

`drawio_export` with `animated: true` and `mode: "final"` compiles the portable sequence into standalone SVG CSS, verifies that motion exists, and keeps the editable diagram embedded by default. Animated mode defaults to SVG when `format` is omitted. It rejects non-SVG formats, preview mode, malformed or dangling animation references, and effects that cannot be represented reliably without draw.io's JavaScript viewer.

**Portable standalone-SVG actions:**

| JSON action | Required fields | Result |
|-------------|-----------------|--------|
| `opacity` | `cells`, `value` from 0 to 1 | Set opacity immediately |
| `show` / `hide` / `toggle` | `cells` | Change visibility immediately |
| `fadeIn` / `fadeOut` | `cells`, optional `delay` in ms | Fade to visible/hidden; default 1000ms |
| `fadeTo` | `cells`, `value`, optional `delay` | Fade to a specific opacity |
| `wait` | non-negative milliseconds | Delay the next sequential step |

Rules:

- `cells` is an array of cell ids. `"*"` selects all vertices and edges; `excludeCells` removes ids from that selection.
- Steps run sequentially. Add `"immediate":true` to a following step to run it in parallel with the previous step. Do not target the same cell twice in one parallel batch.
- `loop` and `enabled` default to `true`. Set `loop:false` for a one-shot sequence or `enabled:false` to retain but disable it.
- Use `opacity` to establish an initially hidden state. Do **not** set `visible="0"`: draw.io omits that cell from SVG, so it cannot be revealed later.
- Always specify explicit fade delays for deliberate pacing. Keep labels visible long enough to read and avoid fast flashing.
- Standalone SVG intentionally rejects draw.io viewer-only actions such as wipe/pop, highlight, dynamic flow toggles, style changes, navigation, tags, layers, and links. Use persistent `flowAnimation=1;` on an edge for connector motion.
- The generated SVG includes a `prefers-reduced-motion` fallback that stops motion and shows sequenced cells. Export a static PNG fallback too unless the user requests SVG only.
- PNG previews are static geometry reviews. Cross-check sequence order, targets, timing, direction, and loop settings structurally; only a verified final animated-SVG result proves the export retained animation.

### Distributing connections on a shape

When multiple edges connect to the same shape, assign different entry/exit points to prevent stacking:

| Position | exitX/entryX | exitY/entryY | Use when |
|----------|-------------|-------------|----------|
| Top center | 0.5 | 0 | connecting to node above |
| Top-left | 0.25 | 0 | 2nd connection from top |
| Top-right | 0.75 | 0 | 3rd connection from top |
| Right center | 1 | 0.5 | connecting to node on right |
| Bottom center | 0.5 | 1 | connecting to node below |
| Left center | 0 | 0.5 | connecting to node on left |

**Rule:** if a shape has N connections on one side, space them evenly (e.g., 3 connections on bottom → exitX = 0.25, 0.5, 0.75)

### Choosing the anchor side by relative position

Before spreading multiple edges on one side, pick the side that faces the peer. A wrong side forces the connector to backtrack around the shape, adding length and bends. Use the dominant center-to-center direction from source to target:

| Target relative to source | Source exit | Target entry |
|---------------------------|-------------|--------------|
| Right (`dx` dominant) | `exitX=1` | `entryX=0` |
| Left (`dx` dominant) | `exitX=0` | `entryX=1` |
| Below (`dy` dominant) | `exitY=1` | `entryY=0` |
| Above (`dy` dominant) | `exitY=0` | `entryY=1` |

`drawio_validate` warns when a pinned border anchor faces away from its adjacent waypoint, or from its peer when the edge has no waypoints, and suggests complete side-center `exit*` or `entry*` properties. Keep the facing side when distributing several connections; spread their positions along that side rather than moving them to non-facing sides. Leave the anchor unpinned when the relative direction is genuinely ambiguous so draw.io can choose it.

### Color palette (fillColor / strokeColor)

*Classic draw.io palette. Use it only when the user explicitly asks for the classic draw.io colors; otherwise use the active theme from `references/style-presets.md` (Light unless the user asks for Dark or Multi-color).*

| Color name | fillColor | strokeColor | Use for |
|-----------|-----------|-------------|---------|
| Blue | `#dae8fc` | `#6c8ebf` | services, clients |
| Green | `#d5e8d4` | `#82b366` | success, databases |
| Yellow | `#fff2cc` | `#d6b656` | queues, decisions |
| Orange | `#ffe6cc` | `#d79b00` | gateways, APIs |
| Red/Pink | `#f8cecc` | `#b85450` | errors, alerts |
| Grey | `#f5f5f5` | `#666666` | external/neutral |
| Purple | `#e1d5e7` | `#9673a6` | security, auth |

### Legend (auto-generate from the palette)

When a Multi-color (or explicitly requested classic) diagram uses 3+ semantic colors, add a legend so the color coding is self-explanatory. Generate it mechanically from the roles actually present — never invent legend entries that aren't in the diagram:

```xml
<!-- Legend container: place in a corner clear of the diagram (e.g. below-left) -->
<mxCell id="legend" value="Legend" style="rounded=0;whiteSpace=wrap;html=1;fillColor=none;strokeColor=#666666;verticalAlign=top;fontStyle=1;" vertex="1" parent="1">
  <mxGeometry x="40" y="720" width="180" height="110" as="geometry"/>
</mxCell>
<!-- One swatch + label pair per used role, 24px row pitch, children of the legend -->
<mxCell id="leg1" value="" style="rounded=0;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;" vertex="1" parent="legend">
  <mxGeometry x="10" y="30" width="30" height="16" as="geometry"/>
</mxCell>
<mxCell id="leg1t" value="Service" style="text;html=1;align=left;verticalAlign=middle;" vertex="1" parent="legend">
  <mxGeometry x="50" y="28" width="120" height="20" as="geometry"/>
</mxCell>
```

Rules: swatch colors come from the active palette (preset or the table above) with the **role name** as the label (Service, Database, Queue, …); height = `30 + 24 × rows`; the legend is a container (`parent="legend"`, relative coordinates); skip it entirely for single-color diagrams.

### Layout tips

**Spacing — scale with complexity:**

| Diagram complexity | Nodes | Horizontal gap | Vertical gap |
|-------------------|-------|----------------|--------------|
| Simple | ≤5 | 200px | 150px |
| Medium | 6–10 | 280px | 200px |
| Complex | >10 | 350px | 250px |

**Routing corridors:** align peer responsibility groups along the main reading direction. Between rows or columns, leave an extra ~80px corridor for connectors and their labels, with more room where several paths run in parallel. Never place a shape in a gap that edges need to traverse.

**Grid alignment:** snap all `x`, `y`, `width`, `height` values to **multiples of 10** — this ensures shapes align cleanly on draw.io's default grid and makes manual editing easier.

**General rules:**
- Run `drawio_fit_canvas` after every layout change so `pageWidth`/`pageHeight` track the content; it keeps the recommended 40px outer margin (DrawMe warns below the 20px minimum)
- Plan a grid before assigning x/y coordinates — sketch node positions on paper/mentally first
- Group related nodes in the same horizontal or vertical band
- Use `swimlane` cells for logical grouping with visible borders
- To force straight vertical connections, pin entry/exit points explicitly on edges:
  `exitX=0.5;exitY=1;exitDx=0;exitDy=0;entryX=0.5;entryY=0;entryDx=0;entryDy=0`
- Center a child under its parent when that creates a clear path; do not force symmetry at the cost of traceability
- **Event bus pattern**: try a bus in the **center of the service row** when services on either side can reach it with short horizontal arrows (`exitX=1` for sources to the left, `exitX=0` for sources to the right). Keep enough room to distinguish publish and consume paths, and trace the result.

**Avoiding edge-shape overlap:**
- If branches interleave because of node order, compare a layered placement on a copy: order peers within rows or columns so related paths can run together without hiding which arrow goes where. Keep the original connections; route edges spanning several layers around the outside where that keeps them clear.
- For star/hub layouts, try the hub in the center with satellites around it. Prefer the placement that makes the named trace easier to follow, not the most symmetric one.

**Comparing layouts:** keep the same graph, labels, theme, renderer, fonts, export settings, and viewing width; change one placement or routing choice at a time. Run `drawio_validate` on both copies. Keep errors, warnings, and observations distinct, and record `complete` and the separate counts (`through`, `crossings`, `overlaps`, `anchors`). Compare the weighted `score.total` only across complete validations of the same graph. Resolve any reported limit or read/parse problem first; an incomplete report is not clean. Auto-routes without explicit waypoints are unchecked, and direct-line route predictions are observations to inspect, not detected crossings or proof of a clean route. Judge content changes against the requested facts, not scores from different graphs. Only the rendered export shows whether the reader can follow the path; if it was not inspected, report the result as unverified.

**Native routing trial:** only for a persistent, named routing defect on hand-authored XML after local repair and placement have been considered. On disposable copies, compare one native routing or parallel-edge setting against the current preset, and record the exact Desktop version and platform. Check that the setting actually works there; support for layout or layout-array syntax does not establish support for a particular router. DrawMe's `drawio_layout` accepts only its existing presets, not arbitrary layout JSON. Its merge takes first-page cell geometry only, not styles. Do not copy native styles to rescue a trial. Reopen the merged file and check IDs, labels, containment and grouped endpoints, original style keys, unaffected nodes, other pages, and any stored motion. Inspect an export from that **merged native file**, not intermediate output. Keep the original if the setting is unsupported, the gain disappears after the merge, or there is no visible improvement or native fidelity is lost. For converted Mermaid, keep the placement from conversion: no second `drawio_layout` pass (see [Mermaid quirks](mermaid-authoring.md#mermaid-quirks-that-matter-for-drawio-conversion)).

