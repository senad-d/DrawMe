# Improve diagram readability without replacing draw.io

Kind: decision

- Status: proposed
- Date: 2026-12-01

## Context and problem statement

How should DrawMe improve its output so that “the diagrams should follow design best practices”? **Keep the editable `.drawio` graph and judge improvement by what a reader can understand in its export.** A reader should be able to identify the subject, follow a relationship to the right endpoint and read its label at the intended size. A new layout engine is useful only if it helps with an observed failure.

Today `/drawme` sends the request, renderer capabilities and authoring references to Pi; the model constructs the diagram. It prefers editable Mermaid conversion for standard diagrams without custom styling, and uncompressed XML for precise notation, styling or placement. The optional native layout tool offers six presets on the first page of XML. It checks cell IDs, parents and terminals and copies back only geometry. Fitting then sizes the page around the content; it does not untangle a connection. See the [command handler](../../src/index.ts#L476-L501), [authoring choices](../../assets/references/mermaid-authoring.md#when-to-prefer-each-authoring-mode), [`applyLayout`](../../src/editable-import.ts#L182-L222) and [`fitCanvasFile`](../../src/fitcanvas.ts#L145-L174).

DrawMe already asks for a primary path, consistent typography, alignment and restrained color. It validates edits and asks for four preview passes: fit, placement, connectors, then typography and meaning. Without an attached image, it uses validation and a structural read-back and does not claim visual inspection. These are instructions for review, not a guarantee of legibility. See [style presets](../../assets/references/style-presets.md#applying-a-theme) and [`drawmeWorkflow`](../../src/workflow.ts#L91-L104).

The [example assertions](../../tests/examples.test.ts#L122-L194) check properties such as theme, relationship direction and motion; the [native checks](../../tests/native-artifacts.test.ts#L358-L417) exercise conversion, preservation and fit. Neither is a comparison of how easily someone can read two layouts. This decision draws on source and documentation, not a prototype or an inspection of rendered examples. Version numbers below identify the research snapshot, not minimum supported versions or a quality ranking.

## Decision drivers

| Driver | Source |
| --- | --- |
| Preserve what the user can edit: individual shapes, meaningful connectors, groups, labels, styles and untouched pages. A good-looking picture inside a `.drawio` file is not an editable graph. | [`convertMermaid` and `applyLayout`](../../src/editable-import.ts#L152-L222) |
| Make the diagram answer one reader's question. For architecture, choose a view and level of detail; name its scope and label relationships with direction and purpose. Keep notation meaningful for other families (e.g. cardinality for ER, message order for sequence). | [C4 diagrams](https://c4model.com/diagrams), [C4 notation](https://c4model.com/diagrams/notation), [DrawMe's type-specific review](../../assets/references/diagram-types.md) |
| Make connections traceable before polishing symmetry. In one graph-reading experiment, reducing crossings mattered more than reducing bends or increasing symmetry; orthogonal gridding alone gave no significant benefit. This is a priority, not a universal crossing budget. | [H. Purchase, *Which aesthetic has the greatest effect on human understanding?*](https://link.springer.com/chapter/10.1007/3-540-63938-1_67#Abs1) |
| Make the export readable without relying on color alone. Use WCAG contrast guidance as a design reference: 4.5:1 for ordinary text, 3:1 for qualifying large text, and 3:1 against adjacent colors for essential graphical objects where applicable. These are not a claim of file-format conformance. | W3C: [text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html), [non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html), [use of color](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html) |
| Distinguish measurable geometry from what draw.io actually paints. Compare validation scores **only for complete variants of the same graph**; they weight route-throughs, crossings, overlaps and facing-anchor defects. An unchecked auto-route is not a measured crossing or a clean route. | [`ValidateResult` and weights](../../src/validate.ts#L39-L78), [workflow's route-review rule](../../src/workflow.ts#L95-L101) |
| Weigh every new runtime or adapter against the existing local path: Node ≥22.19, one direct runtime npm dependency, native draw.io for rendering, and XML authoring even without conversion or layout. | [Package manifest](../../package.json#L34-L76), [workflow fallbacks](../../src/workflow.ts#L115-L117) |

## Considered options

| Option | What it is | Cost to adopt | What it rules out |
| --- | --- | --- | --- |
| Native draw.io with targeted design review | Retain both authoring paths. Use same-graph comparisons to decide whether to change a design rule, node placement or edge routing. | Review effort and native-renderer compatibility checks; no additional engine. | No promise of automatic visual quality, or of native layout without Desktop. |
| ELK.js as a geometry engine | Send a sized graph to JS and map the layout back to native cells. | New library plus a two-way geometry adapter, including nested groups, ports and edge sections. | No theme, font measurement, renderer or `.drawio` writer supplied. |
| Graphviz as a geometry engine | Use `dot` ranks and positioned JSON as the basis for placement. | A binary or WASM binding and a mapping of units, fonts and paths to cells. | Its orthogonal mode cannot deliver port-aware, labelled `dot` routing by itself. |
| Mermaid as the primary authoring path | Generate family-specific text for more requests; convert via Desktop or render via Mermaid CLI. | Existing conversion is cheapest; a standalone renderer adds a browser path and another output to reconcile. | Mermaid-rendered SVG is not a native graph. Family-specific layout is not arbitrary XML placement. |
| D2 as the primary compiler | Generate D2 source and render its themed, laid-out diagram. | A local binary or JS/WASM runtime plus a native graph adapter if editability must survive. | D2's documented outputs do not include `.drawio`. |
| LikeC4 for model-derived architecture views | Generate multiple scoped views from a software model and export them as editable native graphs. | New architecture language, layout toolchain and a higher Node floor for the inspected release. | View export does not round-trip the model or cover DrawMe's non-architecture diagram families. |

The control for comparison is the current workflow unchanged. These are choices about what to rely on for improvement; borrowing a review practice from a tool does not require adopting its runtime. Versioned evidence for each trade-off follows.

## Pros and cons of the options

### Native draw.io with targeted design review

| For or against | Evidence | Source |
| --- | --- | --- |
| For | Desktop 30.2.4 already declares custom layout arrays. The 32.7.4 resolver distinguishes ELK placement, `libavoid` obstacle-avoiding routing and `parallels` separation. That makes routing without wholesale rearrangement worth comparing when boxes already read well. | [30.2.4 CLI](https://github.com/jgraph/drawio-desktop/blob/v30.2.4/src/main/args.js#L10-L33), [32.7.4 resolver](https://github.com/jgraph/drawio/blob/v32.7.4/src/main/webapp/js/diagramly/EditorUi.js#L31627-L31697) |
| Against | DrawMe allowlists six presets for headless use. Its merge retains geometry, **not** a router's changes to edge styles or anchor style keys. Inspect the render of the merged `.drawio`, not just the subprocess output. Array syntax at 30.2.4 does not prove a later router works there. | [`LAYOUT_PRESETS` and `layoutArgs`](../../src/editable-import.ts#L28-L57), [`applyLayout`](../../src/editable-import.ts#L182-L222), [32.7.4 CLI](https://github.com/jgraph/drawio-desktop/blob/v32.7.4/src/main/args.js#L15-L36) |

### ELK.js as a geometry engine

| For or against | Evidence | Source |
| --- | --- | --- |
| For | ELK Layered exposes rank spacing, crossing minimization, labels, hierarchy and constrained ports. This is a plausible alternative if native placement cannot keep grouped endpoints or their labels apart. | [ELK Layered algorithm](https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html) |
| Against | ELK.js 0.12.2 computes geometry, not drawings. DrawMe would have to supply dimensions and translate parent-relative coordinates and routed edge sections back to `mxGeometry`. A shared ELK name does not imply the same result as Desktop. | [ELK.js 0.12.2](https://github.com/kieler/elkjs/tree/0.12.2), [ELK JSON format](https://eclipse.dev/elk/documentation/tooldevelopers/graphdatastructure/jsonformat.html) |

### Graphviz as a geometry engine

| For or against | Evidence | Source |
| --- | --- | --- |
| For | Graphviz 16.1.2 offers directed layering with rank and separation controls. `json` and `json0` include positioning, so a comparison need not replace draw.io as renderer. | [16.1.2 release](https://gitlab.com/graphviz/graphviz/-/releases/16.1.2), [`dot`](https://graphviz.org/docs/layouts/dot/), [JSON outputs](https://graphviz.org/docs/outputs/json/) |
| Against | `splines=ortho` does not handle ports or, in `dot`, edge labels. That matters for an ER relationship tied to a specific row. It is a limit of this routing mode, not a claim that Graphviz lacks ports. Font resolution also depends on the environment. | [Spline modes](https://graphviz.org/docs/attrs/splines/), [font resolution](https://graphviz.org/docs/attrs/fontname/), [DrawMe ER review](../../assets/references/diagram-types.md#erd-entity-relationship-diagram) |

### Mermaid as the primary authoring path

| For or against | Evidence | Source |
| --- | --- | --- |
| For | Concise text suits standard flows and sequences. Upstream Mermaid 12.4.1 bundles ELK by default for supported families in its full build. Independently of layout, `accTitle` and `accDescr` show how SVG can carry a diagram's purpose and description. | [Versioned layouts](https://github.com/mermaid-js/mermaid/blob/mermaid%4012.4.1/packages/mermaid/src/docs/config/layouts.md), [accessible diagrams](https://github.com/mermaid-js/mermaid/blob/mermaid%4012.4.1/packages/mermaid/src/docs/config/accessibility.md) |
| Against | Desktop's editable conversion is distinct from Mermaid CLI's SVG/PNG/PDF rendering. Upstream family support, defaults and accessibility metadata are not evidence of parity after conversion. For a converted diagram keep its placement; don't send it through a second layout pass. | [Mermaid CLI 12.2.0](https://github.com/mermaid-js/mermaid-cli/blob/12.2.0/README.md), [DrawMe's converter guidance](../../assets/references/mermaid-authoring.md#mermaid-quirks-that-matter-for-drawio-conversion) |

### D2 as the primary compiler

| For or against | Evidence | Source |
| --- | --- | --- |
| For | D2 0.10.1 bundles three local engines: Dagro (Dagre), elk-go and TALA. TALA, included under D2's MPL-2.0, separates placement, packing, routing and label placement. For eligible edits it can preserve earlier geometry. Borrow the test: does fixing one label unnecessarily move the rest of the diagram? | [D2 0.10.1](https://github.com/d2lang/d2/blob/v0.10.1/README.md), [tagged TALA notes](https://github.com/d2lang/d2/blob/v0.10.1/d2layouts/d2talalayout/README.md) |
| Against | Themes and local rendering solve presentation for D2's own model. Neither the CLI output list nor the JS compile/render interface supplies native draw.io cells, ports or stored DrawMe motion. Delivering those would be adapter work, not a format switch. | [D2 outputs](https://github.com/d2lang/d2/blob/v0.10.1/README.md), [D2.js interface](https://github.com/d2lang/d2/blob/v0.10.1/d2js/js/README.md) |

### LikeC4 for model-derived architecture views

| For or against | Evidence | Source |
| --- | --- | --- |
| For | LikeC4 1.61.1 exports computed architecture views as editable draw.io pages. Its exporter derives anchors and waypoints from routed paths, including parallel relationships. It's a concrete reference if two arrows separate in the layout engine but coincide after native export. | [1.61.1 release](https://github.com/likec4/likec4/releases/tag/v1.61.1), [tagged XML generator](https://github.com/likec4/likec4/blob/v1.61.1/packages/generators/src/drawio/generate-drawio.ts#L574-L719) |
| Against | Draw.io receives the view, not the rules that generated it. Despite a README mention, the tagged CLI does not register a general draw.io import command. Node ≥22.23.3 and the Graphviz-based toolchain are a poor default trade for users who want a single flowchart. | [Integration contract](https://likec4.dev/tooling/drawio/), [tagged commands](https://github.com/likec4/likec4/blob/v1.61.1/packages/likec4/src/cli/index.ts#L45-L79), [versioned package metadata](https://registry.npmjs.org/likec4/1.61.1) |

## Decision outcome

**Recommend the native draw.io path; use the reader's difficulty to choose the intervention.** Do not add a compiler or change the default layout on the strength of a feature list. Keep today's output as the control. Give the following design choices precedence, in order:

1. **If the reader cannot tell what the diagram explains, edit the content.** Give the view a title that states its type and scope. Group peers by responsibility and name the action on each ambiguous relationship. For C4, show the level the audience needs instead of fitting every level on one page. For an ERD, retain keys and cardinality rather than simplifying away what a reader came to find. [C4 review checklist](https://c4model.com/diagrams/checklist) · [DrawMe type presets](../../assets/references/diagram-types.md)
2. **If the reader loses a connection, fix the path, not the palette.** Align peers along the main reading direction and reserve space between groups for connectors and labels. When endpoints are already well placed, try separating the parallel paths or changing waypoints before moving the nodes. If branches interleave because of node order, compare a layered placement instead. Prefer a traceable route with a bend over a straight one that crosses an unrelated box. [Purchase study](https://link.springer.com/chapter/10.1007/3-540-63938-1_67#Abs1) · [DrawMe routing guidance](../../assets/references/xml-authoring.md)
3. **If the reader cannot read a label or distinguish a role, fix the export at its reading size.** Size boxes for their text before fitting the canvas; use type size and weight for hierarchy. Preserve the requested theme; pair color with a name, shape or line pattern. Check muted detail text and secondary arrows against their actual backgrounds, not just against a palette swatch. For a web-published diagram, pair a short identification with a text account of the essential relationships. [Style presets](../../assets/references/style-presets.md#applying-a-theme) · [W3C complex images](https://www.w3.org/WAI/tutorials/images/complex/)

For persistent routing failures on XML-authored graphs, the first engine comparison should be **one version-checked native routing or parallel-edge setting against the current preset**, on a copy. Do not expose arbitrary layout JSON, relayout an already placed Mermaid import, or silently copy all native styles. If the geometry-only merge loses the benefit, retain the original rather than exchanging authored notation for a cleaner-looking line.

Reopen the engine choice only for a named failure the native path cannot remedy: compare ELK.js for constrained ports, Graphviz for directed ranking, or LikeC4 if the requirement becomes many views of one architecture model. Reconsider standalone Mermaid or D2 if text source and rendered images become acceptable *instead of* editable native cells. None of the research establishes a visual winner.

### Consequences

| Consequence | Good or bad |
| --- | --- |
| A label, grouping or contrast issue can be fixed without introducing a second representation of the diagram. A measured routing failure has a narrower remedy than “replace the renderer.” | Good |
| Existing users retain editable XML, standard Mermaid conversion when supported, their theme, and manual placement as a fallback. No new runtime or increase to the supported Desktop minimum follows from this decision. | Good |
| Validation can catch structural regressions, but a person or image-capable reviewer still has to read the rendered result. A complete low score cannot establish semantic accuracy or accessibility. | Cost |
| Native layout still means first-page geometry only; no promise of routing features on older Desktop releases. More specialized engines may outperform it on particular inputs, and that opportunity remains open pending evidence. | Limitation |

### Confirmation

**Compare delivered diagrams, not engine screenshots.** Use paired copies of the [Light installation guide](../../example/drawme-installation-guide.drawio), [Multi-color user journey](../../example/drawme-how-it-works.drawio) and [Dark orders architecture](../../example/event-driven-orders.drawio). Pick the example that exhibits the suspected problem; do not assume it has a defect. Include the others as regression controls. Record the reader's question and intended display width before making a change.

| Check | Evidence for the decision |
| --- | --- |
| Fair comparison | Keep the request, content, theme, renderer version, fonts, export format and viewing size fixed for layout comparisons. Change one thing. Retain the two exported images and their editable sources. For a content change, judge against the requested facts, not a score from a different graph. |
| Native fidelity | Reopen the delivered `.drawio`; verify IDs, containment, terminals, labels, styles, other pages and any motion references still mean the same thing. Move a node on a disposable copy: the line must stay attached to the correct endpoint. Validate both; record completeness and separate through/crossing/overlap/anchor counts. Do not count uninspected routes as clean. |
| Reader's result | At the intended width, have a reader trace a named relationship in each render without the source. For the orders graph: “Which queue sends failed messages to the dead-letter queue, and under what condition?” Check the answer against the [authored relationship](../../tests/examples.test.ts#L159-L174). Record wrong turns or ambiguous paths, visible route-throughs and clipped labels. Check contrast and whether roles remain distinguishable without hue. |
| Adoption rule | Adopt a change only when it removes a recorded defect or makes the previously ambiguous reading task answerable, with no lost facts, broken native elements or new reading defects in the controls. For a new engine also compare elapsed time, memory and installation requirements on the same fixtures. If there is no visible gain, keep the current path; if no render was inspected, record the result as unverified. |

The [native comparison evidence](readability-evidence/README.md) records the first paired trials, including unchanged controls, a rejected alternative and an independent check of the delivered editable PNG. These captures used Desktop 32.4.1; the 32.7.4 link below refers to the earlier research.

For a routing comparison, explicitly record the native version and inspect **the export rendered from the merged file**. DrawMe gates Mermaid/layout at 30.2.4 and explicit page-index rendering at 32.4.1 ([capability constants](../../src/renderer.ts#L19-L20)); evidence from a newer release is not a reason to require it for existing diagrams.

## More information

- [DrawMe tool and validation reference](../reference.md)
- [DrawMe example sources and paired exports](../../README.md#examples)
- [Native artifact checks and their renderer requirements](../../tests/native-artifacts.test.ts)
- [draw.io Desktop 32.7.4 release used for comparison](https://github.com/jgraph/drawio-desktop/releases/tag/v32.7.4)
- [LikeC4's documented routing controls and limits](https://github.com/likec4/likec4/blob/v1.61.1/apps/docs/src/content/docs/dsl/Views/layout.mdx)

## Open questions

| Question | Who can answer | What waits for it |
| --- | --- | --- |
| Unverified: Which defects most often prevent someone from answering the intended question in real DrawMe outputs? | Diagram authors and intended readers comparing paired source and export examples. | Which design rule to refine first; no basis yet for a wholesale layout change. |
| Unverified: On which Desktop versions and platforms does a routing or parallel-edge setting work headlessly and survive the geometry-only merge, including labelled edges and grouped endpoints? | A maintainer comparing the staged result, merged XML and final render on those versions. | Any new native layout setting or different minimum version. |
| Unverified: Which upstream Mermaid diagram families, layout choices and accessible descriptions survive Desktop conversion and final export? | A maintainer converting representative inputs on the supported Desktop versions and inspecting both outputs. | Any expansion of the Mermaid preference or promise about exported metadata. |
| Unverified: Does an external engine materially improve the same reader task after native round-trip, without breaking notation, destabilizing unaffected elements or imposing unacceptable runtime cost? | A maintainer measuring the same inputs and readers inspecting the paired renders. | Any new engine dependency; a tagged feature list alone is insufficient. |
