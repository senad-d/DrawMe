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

The page follows from the layout, never the reverse: author elements with generous spacing first, then run `drawio_fit_canvas` to resize `pageWidth`/`pageHeight` to the visible content plus a margin (default 40px) and shift content to the margin origin. Run it again after every move, resize, container change, layout pass, legend addition, or waypoint edit, and treat each run as a source edit to validate.

When elements overlap or cannot fit, do not shrink or cram them to preserve the current page: move them apart with proper spacing and refit the canvas so the page grows around them. The reverse problem — a page much larger than content — creates unreadable full-diagram previews and an excessive-empty-space warning; the same fit run tightens it.

Background for manual sizing (what the fit computes): visible top-level vertex/container rectangles as `(x, y, x + width, y + height)` with ancestor container offsets added for nested children, expanded by separately sized edge labels and explicit waypoints; content shifted so minimum `x`/`y` sit at the margin (DrawMe warns below the **20px minimum**); `pageWidth`/`pageHeight` set to the bounds plus the margin on each side. Automatic edge routes still need preview inspection, and invisible helpers or intentional relative border ports never count as page-extending content.

### Typography, padding, and labels

- Follow the [theme's type hierarchy](style-presets.md#applying-a-theme): one family, 28px title, 16px optional subtitle, **14px for body/node labels** and **12px for connectors and detail**. Compact border ports and notation-mandated annotations may use 9–10px when their short labels remain legible; record the exception during review.
- Add `whiteSpace=wrap;html=1;` to labeled nodes. Use about 10–16px visual padding (`spacing=10;` or directional spacing) between text and shape borders.
- Size a node for the rendered lines, not only character count. A conservative height is `line count × (fontSize × 1.25) + top/bottom padding`; allow additional room for container title bands and icon shapes.
- Estimate width from the longest line (`characters × fontSize × 0.6 + left/right padding`), then verify by preview. Keep boxes visually snug: for a short label, prefer the estimated width plus about 24px total padding over a large reused default. Preserve intentional uniform sizing among peer nodes when it improves alignment. Insert deliberate `&#xa;` breaks for long labels rather than forcing a very wide node.
- Prefer two or three concise lines. If a label remains long, enlarge the node, shorten the wording without changing meaning, or split details into a note/legend. Never reduce important body text merely to fit existing geometry.
- The editable canvas is fixed; a narrow viewer scales it rather than reflowing it. At a full-page overview, keep the subject, major groups, and direction discernible. Check full-size or zoomed content for uncut text and clear links. If labels are unreadable at normal review size, simplify the layout, shorten subordinate labels, tighten the canvas, or split into focused pages; never accept an unreadable full view as passing typography.

### Fix recipes: visual defect → source edit

When the preview critique narrows a finding down to specific cells, apply the matching recipe — then validate, re-export, and confirm the defect is gone in the new image:

| Visual defect (seen in the preview) | Fix |
|-------------------------------------|-----|
| Two shapes (or their labels) touch or overlap | Increase the affected gap within the view's placement rules, then `drawio_fit_canvas` — never shrink content |
| Label text touches or crosses its own shape border | Enlarge the node per the sizing formulas above, add `spacing=10;`, or insert `&#xa;` breaks |
| Label text clipped / cut off mid-word | Same as above — the node is too small for the rendered lines |
| Edge label struck through by its own line, or hugging it | Lift the label off the line with an offset in the edge's label geometry (example below) and match `labelBackgroundColor` to the background behind it |
| Edge label overlaps another edge, label, or shape | Slide it along the edge (geometry `x` between `-1` and `1`) toward a clear stretch, plus the offset/background above |
| Any text with a line running underneath it | Reroute the edge around the text with waypoints, or move the label — text over lines is never acceptable |
| Arrowhead buried in a bend or hidden by a shape | Keep the final segment before the target ≥20px: move the last waypoint or increase spacing |
| Edge passes through a shape it does not connect | Add waypoints around it, or move the shape out of the routing corridor |
| Two edges stacked on the same path | Spread their entry/exit points (see the distribution table below) |
| Edge detours or makes needless 90° bends | Re-pin its exit/entry to the side facing the peer (see the facing table below); add waypoints only if a shape still blocks the corridor |
| Box has excessive empty side margins | Tighten it using the label-width estimate while preserving deliberate uniform sizing among peer nodes, then `drawio_fit_canvas` |
| Icon shape's label overlaps the icon artwork | Move the label outside: `verticalLabelPosition=bottom;verticalAlign=top;` with a label backing that matches the actual background |
| Content touching a page edge, uneven margins, or big empty areas | Re-space the elements if needed, then run `drawio_fit_canvas` |

**Positioning an edge label** — the edge's own label is placed by its geometry: `x` runs along the edge from `-1` (source) through `0` (center) to `1` (target), and an `<mxPoint as="offset">` shifts it in page pixels (negative `y` = up):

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

For nested elements (such as components within a responsibility boundary or workloads within an environment), use draw.io's parent-child containment — do **not** just place shapes on top of larger shapes. Reserve a title band above children (`startSize` for horizontal swimlanes) and leave an even inset on open sides. For example, start with a 30px title band and 20px child inset; grow the band for wrapped titles and keep routes clear of the text.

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
<!-- Generic orthogonal arrow — use the selected notation for specialized edges -->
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
- For general orthogonal edges, start with `rounded=1;orthogonalLoop=1;jettySize=auto`. Do not replace a view's straight message arrows, row-level associations, or other notation with generic routing.
- Pin `exitX/exitY/entryX/entryY` on the facing sides when multiple connections need separation. Space ordinary edges over clear slots; preserve specific message heights, field-row anchors, and decision exits where they carry meaning.
- Add `<Array as="points">` waypoints when an edge must detour around an intermediate shape
- **Leave room for arrowheads:** the final straight segment between the last bend and the target shape must be ≥20px long. If too short, the arrowhead overlaps the bend and looks broken. Fix by increasing node spacing or adding explicit waypoints
- **Obstacle-avoiding routing (draw.io ≥ 30):** the desktop editor can recompute connectors around shapes without moving nodes. This is an interactive editor feature, not a `drawio_layout` preset. If a dense diagram still has crossings after preview, offer to open the `.drawio` in draw.io desktop for manual routing.

### Motion with `drawio_animate`

Validate and review the static page first. Then work from a copy of the diagram: `drawio_animate({ "input": "login-flow.drawio", "auto": true })` builds and saves a first pass. Check the storyboard and the returned `generatedSteps`. Copy those steps into `steps` for the next call (omit `auto`) and edit the timing or targets rather than rewriting the XML. After a layout-only edit, call `drawio_animate({ "input": "login-flow.drawio" })` to replay the stored spec without saving new steps.

On a copy of [`diagrams/login-flow.drawio`](https://github.com/senad-d/DrawMe/blob/main/diagrams/login-flow.drawio), this replacement animates the three forward hops from Browser (`4`) to CDN (`5`), API Gateway (`6`), and Auth Service (`7`). CDN starts entering 200 ms before the first connector finishes. One dot follows the three hops in order; Auth Service stays highlighted while API Gateway dims and returns to full visibility, then the emphasis is released.

```json
{
  "input": "login-flow.drawio",
  "steps": [
    { "effect": "fadeIn", "cells": ["2"] },
    { "effect": "wait", "duration": 400 },
    { "effect": "popIn", "cells": ["4"] },
    { "effect": "drawIn", "cells": ["10"], "duration": 800 },
    { "effect": "popIn", "cells": ["5"], "delay": -200 },
    { "effect": "drawIn", "cells": ["11"] },
    { "effect": "slideIn", "cells": ["6"], "delay": -200 },
    { "effect": "drawIn", "cells": ["12"] },
    { "effect": "popIn", "cells": ["7"], "delay": -200 },
    { "effect": "wait", "duration": 400 },
    { "effect": "travel", "cells": ["10", "11", "12"], "route": "chain", "duration": 2400 },
    { "effect": "wait", "duration": 400 },
    { "effect": "highlight", "cells": ["7"], "sustain": true },
    { "effect": "dim", "cells": ["6"] },
    { "effect": "fadeIn", "cells": ["6"] },
    { "effect": "release", "cells": ["7"] }
  ]
}
```

- **Time the overlaps.** A negative `delay` starts before the normal anchor, not before time 0. Use it for separate cells, not competing effects on the same cell. A dimmed cell can `fadeIn`; a fully visible cell cannot enter again. Reveal a parent before animating its children. Use at most 200 steps and at most 300,000 ms before the hold; positive fractional visual durations are valid.
- **Match effects to the story.** Use `drawIn` and `erase` to reveal or retract a solid, dashed, or flowing connector in enhanced motion. Use `popOut` or `slideOut` when an element should leave, and `distance`, `scale`, or named `ease` to tune the matching effects. Use `dots` for a train on one independent connector, not on a chain. Release a held highlight before exiting or highlighting that cell again.
- **Review before sharing.** Run `drawio_validate` after saving motion. Pacing warnings are advice, not validation errors. The board keeps at most 12 captioned tiles, including selected mid-step states. Inspect a caption during an overlap or partial draw; for playback-only routes, easing, continuous travel, and the loop reset, open the SVG in a browser. The reduced-motion view shows the final state before reset. Keep a static PNG fallback for viewers that strip animation.
- **Know what replays.** Explicit steps and auto save the enhanced `["drawmeMotion/2", …]` format; simple replay preserves legacy object playback. Enhanced loops fade back to the initial state inside the hold unless `loopFade` or `hold` is `0`. See the [tool reference](../../docs/reference.md#drawio_animate) for the full options, timing rules, storage and output details.

### Timed page animation in standalone SVG

Use this native draw.io sequence only when draw.io's own viewer must play the animation; otherwise prefer `drawio_animate`. An enabled native page sequence cannot coexist with DrawMe motion on the same page.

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

For ordinary box-to-box edges, assign different entry/exit points to prevent stacking. Keep the notation's own anchors for lifelines, field rows, and other specialized endpoints.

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

*Classic draw.io palette. Use it only when the user explicitly asks for the classic draw.io colors; otherwise use the active [theme](style-presets.md) (Light unless the user asks for Dark or Multi-color).*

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

Include a legend for Multi-color role coding, or when another visual convention needs explaining. Use only meanings actually present; do not make a legend the sole cue for boundaries, return messages, or decisions:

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

For a role legend, swatch colors come from the active palette with the **role name** as the label (Service, Database, Queue, …). In this example, height = `30 + 24 × rows`, and legend children use `parent="legend"` and relative coordinates.

### Layout tips

Use the [selected view](diagram-types.md#choose-a-view) to set the composition first. The gaps below are starting points for **independent boxes**, not for sequence message rows, entity fields, or nested children. Give each peer set a repeated gap and align its leading edges or centers. Leave enough height for wrapped labels rather than reducing type.

| Diagram complexity | Nodes | Horizontal gap | Vertical gap |
|-------------------|-------|----------------|--------------|
| Simple | ≤5 | 200px | 150px |
| Medium | 6–10 | 280px | 200px |
| Complex | >10 | 350px | 250px |

**Routing corridors:** reserve an open route between rows, columns, or group boundaries where edges need to pass. Start with about 80px of additional space where labels or multiple routes need clearance; widen that corridor rather than inflating all the gaps. Keep arrowheads and endpoint markers visible.

**Grid alignment:** use the **10px grid** for main boxes and groups. Preserve notation-specific sizes and coordinates where the grid would move a field anchor or break a message row.

**General rules:**
- Run `drawio_fit_canvas` after every layout change so `pageWidth`/`pageHeight` track the content; it keeps the recommended 40px outer margin (DrawMe warns below the 20px minimum)
- Plan a grid before assigning x/y coordinates — sketch node positions on paper/mentally first
- Align related peers horizontally or vertically; use visible `swimlane` boundaries only for real groups the view needs to show
- Place actual hubs centrally if that improves routing without breaking the view's composition
- To force straight vertical connections, pin entry/exit points explicitly on edges:
  `exitX=0.5;exitY=1;exitDx=0;exitDy=0;entryX=0.5;entryY=0;entryDx=0;entryDy=0`
- Center a child under its parent in a tree when that supports straight routing; in a container, align children as peers with clear title and border insets
- **Event bus pattern:** if the architecture has a bus and the composition permits it, center it on the service row for shorter horizontal connections; inspect the route for crossings

**Avoiding edge-shape overlap:**
- Before finalizing coordinates, trace each edge path mentally — if it must cross an unrelated shape, either move the shape or add waypoints
- For tree/hierarchical layouts: assign nodes to layers (rows), connect only between adjacent layers to minimize crossings
- For star/hub layouts: place the hub center, satellites around it — edges stay short and radial
- When an edge must span multiple rows/columns, route it along the outer corridor, not through the middle of the diagram

