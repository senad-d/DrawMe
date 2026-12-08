# Style presets

Every diagram uses exactly one theme, and every output of it (preview PNG, final PNG/SVG/PDF/JPG, animated SVG, storyboard) shows that same theme.

| Theme | When to use |
|-------|-------------|
| **Light** | The default. Use it whenever the user does not explicitly ask for something else. |
| **Dark** | Only when the user explicitly asks for a dark theme, dark background, or dark mode. |
| **Multi-color** | Only when the user explicitly asks for multiple colors, color-coded roles, or a colorful diagram. It applies on Light, or on Dark when the user asks for both. |

Never switch themes on your own because a diagram type, a slide, or a README seems to suit one. A request for a "modern" or "clean" look is still Light. Diagram-type presets and the classic palette in the XML authoring reference contribute structural style keys only (`shape=`, `swimlane`, arrows, `dashed`); replace their colors with the active theme's colors unless the user asks for that notation's standard colors.

## Applying a theme

- **Set the page background** on the model, for example `<mxGraphModel background="#FFFFFF" ...>`. Every export, the animated SVG, and the storyboard read it. DrawMe pins exported SVGs to the authored colors, so a viewer in dark mode never inverts a Light diagram or brightens a Dark one.
- **Accent with restraint.** Follow the view in [Diagram Type Presets](diagram-types.md#choose-a-view). Accent the subject, a key relationship, or a genuine primary journey; keep other connections neutral. Do not invent a main path for a data model or deployment map. Preserve structural connector styles such as dashed returns and ER end markers when applying theme colors.
- **Hierarchy through type.** Use one family (Helvetica by default). Put a title (28px bold) and, when useful, a one-line subtitle (16px, muted) top-left as `text` cells. Lead node labels with the name (14px); add detail only if useful (12px), e.g. `value="&lt;b&gt;API&lt;/b&gt;&lt;br&gt;&lt;font style=&quot;font-size:12px&quot; color=&quot;#64748B&quot;&gt;Process request&lt;/font&gt;"` (use the theme's muted color).
- **Shape language.** Use rounded corners (`absoluteArcSize=1;arcSize=12;`) for ordinary boxes, 1.5px strokes, no `shadow=1`, and generous inner padding (`spacing=12;`). Keep notation-specific shapes and size peers consistently without clipping their labels.
- **Containers recede.** Zones and groups use a near-background tint, a hairline stroke, and a small title at the top-left. Distinguish groups by boundary and label, not tint alone.
- **Numbered steps.** A 28×28 accent badge can mark an explicitly numbered step in a flow. Leave badges off sequence messages: row position shows their order.
- **Whitespace is part of the design.** Follow [XML layout tips](xml-authoring.md#layout-tips) for grid alignment, spacing, and fitting the canvas to the selected composition.
- **Edge labels.** Offset text from the line and set `labelBackgroundColor` to the actual background behind the label (page or container). Inspect muted detail and edge labels for contrast; do not rely on color alone for meaning.
- **Icons.** When icons help, prefer official vendor icons from `drawio_shapesearch` at a consistent size (48×48 inside or beside a node). Never mix icon families in one diagram.
- **Legend.** Light and Dark need none unless a visual convention needs explaining. Multi-color lists exactly the roles used.

## Light (default)

Page background `#FFFFFF`. Title `#0F172A`, body text `#1E293B`, muted text `#64748B`. Accent `#2563EB`.

| Element | fillColor | strokeColor | fontColor |
|---------|-----------|-------------|-----------|
| Node | `#FFFFFF` | `#CBD5E1` | `#0F172A` |
| Focus node (the one or two the diagram is about) | `#EFF6FF` | `#2563EB` | `#1E3A8A` |
| External / secondary node | `#F8FAFC` | `#CBD5E1` | `#475569` |
| Container / zone | `#F8FAFC` | `#E2E8F0` | `#64748B` |
| Edge | — | `#94A3B8` | `#475569` |
| Main-path edge | — | `#2563EB` | `#475569` |
| Badge | `#2563EB` | `none` | `#FFFFFF` |

Ready-to-use styles:

```text
Node:       rounded=1;absoluteArcSize=1;arcSize=12;whiteSpace=wrap;html=1;fontFamily=Helvetica;fontSize=14;spacing=12;strokeWidth=1.5;fillColor=#FFFFFF;strokeColor=#CBD5E1;fontColor=#0F172A;
Focus node: same as Node with fillColor=#EFF6FF;strokeColor=#2563EB;fontColor=#1E3A8A;
Database:   shape=cylinder3;size=12;boundedLbl=1;whiteSpace=wrap;html=1;fontFamily=Helvetica;fontSize=14;strokeWidth=1.5;fillColor=#FFFFFF;strokeColor=#CBD5E1;fontColor=#0F172A;
Container:  rounded=1;absoluteArcSize=1;arcSize=16;whiteSpace=wrap;html=1;container=1;pointerEvents=0;verticalAlign=top;align=left;spacingLeft=16;spacingTop=10;fontFamily=Helvetica;fontSize=13;fontStyle=1;strokeWidth=1.5;fillColor=#F8FAFC;strokeColor=#E2E8F0;fontColor=#64748B;
Edge:       edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;strokeColor=#94A3B8;strokeWidth=1.5;endArrow=blockThin;endFill=1;endSize=6;fontFamily=Helvetica;fontSize=12;fontColor=#475569;labelBackgroundColor=#FFFFFF;
Main edge:  same as Edge with strokeColor=#2563EB;strokeWidth=2;
Badge:      ellipse;aspect=fixed;html=1;fillColor=#2563EB;strokeColor=none;fontColor=#FFFFFF;fontStyle=1;fontSize=13;
Title:      text;html=1;align=left;verticalAlign=middle;fontFamily=Helvetica;fontSize=28;fontStyle=1;fontColor=#0F172A;
Subtitle:   text;html=1;align=left;verticalAlign=middle;fontFamily=Helvetica;fontSize=16;fontColor=#64748B;
```

## Dark (on request)

Page background `#0B1220`. Title `#F8FAFC`, body text `#E2E8F0`, muted text `#94A3B8`. Accent `#60A5FA`.

| Element | fillColor | strokeColor | fontColor |
|---------|-----------|-------------|-----------|
| Node | `#111827` | `#334155` | `#F1F5F9` |
| Focus node | `#0F1E3D` | `#60A5FA` | `#DBEAFE` |
| External / secondary node | `#0F172A` | `#334155` | `#94A3B8` |
| Container / zone | `#0F172A` | `#1F2937` | `#94A3B8` |
| Edge | — | `#475569` | `#CBD5E1` |
| Main-path edge | — | `#60A5FA` | `#CBD5E1` |
| Badge | `#3B82F6` | `none` | `#FFFFFF` |

Use the Light styles with these colors and `labelBackgroundColor=#0B1220;` on edges. Muted label detail lines use `color="#94A3B8"`.

## Multi-color (on request)

Keep the Light or Dark base (background, text, edges, containers, badges) and color nodes by role. Use at most four roles per diagram and add a legend of exactly the roles used.

| Role | Light fill / stroke / font | Dark fill / stroke / font |
|------|----------------------------|---------------------------|
| Service / client | `#EFF6FF` / `#3B82F6` / `#1E3A8A` | `#0F1E3D` / `#60A5FA` / `#DBEAFE` |
| API / gateway | `#EEF2FF` / `#6366F1` / `#312E81` | `#1A1B3D` / `#818CF8` / `#E0E7FF` |
| Data / storage | `#ECFDF5` / `#10B981` / `#064E3B` | `#0B2A22` / `#34D399` / `#D1FAE5` |
| Queue / event | `#FFFBEB` / `#F59E0B` / `#78350F` | `#2A2110` / `#FBBF24` / `#FEF3C7` |
| Security / auth | `#F5F3FF` / `#8B5CF6` / `#4C1D95` | `#221A3D` / `#A78BFA` / `#EDE9FE` |
| Error / alert | `#FEF2F2` / `#EF4444` / `#7F1D1D` | `#2D1416` / `#F87171` / `#FEE2E2` |
| External / neutral | `#F8FAFC` / `#94A3B8` / `#334155` | `#1E293B` / `#64748B` / `#CBD5E1` |

## Motion design

Motion follows the theme: `drawio_animate` uses the theme accent for `highlight` and `travel` by default (`#2563EB` on a light page, `#60A5FA` on a dark one). Pass `color` only to match a Multi-color role. The motion should explain the diagram, not decorate it:

- **Reveal structure before detail.** Show the title and containers before their children. Introduce a node, draw its outgoing connector, then use a small negative `delay` so the destination starts to enter as the line approaches it. For a structural view, reveal groups and associations without implying an execution order.
- **Cascade peers.** Reveal a row of similar nodes in one step with 80–150 ms of `stagger` rather than one step per node.
- **Show traffic only where it exists.** Once the path is visible, use a chained `travel` for one request crossing consecutive directed hops. Use independent travel and `parallel` for concurrent branches, not a chain across a fork. Reveal structural associations without sending dots along them.
- **Keep the focus readable.** Sustain a highlight while explaining a cell, then `release` it. Or `dim` surrounding cells and use `fadeIn` to restore them. Leave legends and annotations static.
- **Pace for reading.** Aim for 400–700 ms entrances, 600–1000 ms draw-ins, a 300–600 ms pause between logical groups, and a 1500–2500 ms loop hold. Keep one full loop around 15 seconds or less. These are guidelines, not validation limits.

Pacing warnings infer groups from the motion phases (structure, build, traffic, focus, and exits), build groups in different containers, and explicit waits. A connector followed by its destination is not by itself a new group. A `wait` or positive `delay` can create the pause; if visual work overlaps the boundary, there is no pause. The heuristic is advice: keep deliberate exceptions if they read well.

Use the storyboard to review order, visibility, and selected intervals where movement can be approximated. Static samples cannot prove easing, a continuous handoff, or a smooth loop reset. Play the SVG in a browser before sharing. See the [motion authoring recipe](xml-authoring.md#motion-with-drawio_animate).
