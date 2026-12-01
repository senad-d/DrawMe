import { FEATURE_MIN, INDEX_MIN, rendererUnavailable, supportsPageIndex, type DrawioInfo } from "./renderer";
import { MAX_STORYBOARD_FRAMES } from "./storyboard";

/**
 * Maximum number of automatic source-correction retries across the visual
 * review. Pass inspection previews (the first preview of each review pass) do
 * not consume retries; one targeted edit → validation → replacement-preview
 * cycle consumes one.
 */
export const AUTOMATIC_CORRECTION_LIMIT = 8;

/**
 * Reference file contents pre-loaded by the `/drawme` command handler so the
 * model starts with everything in context instead of reading files itself.
 * A null entry means the packaged file could not be read; the workflow then
 * falls back to a read-the-file instruction for that topic.
 */
export interface WorkflowReferences {
  diagramTypes: string | null;
  xmlAuthoring: string | null;
  stylePresets: string | null;
  /** Only provided when the CLI supports Mermaid conversion. */
  mermaidAuthoring: string | null;
}

export function rendererFeatures(cli: DrawioInfo): string {
  const status = (supported: boolean | undefined) => supported ? "supported" : `unsupported (requires ${FEATURE_MIN} or later)`;
  return `Mermaid import: ${status(cli.supportsMermaid)}; --layout: ${status(cli.supportsLayout)}.`;
}

function cliStatus(cli: DrawioInfo): string {
  const label = "1. **CLI status (already checked — do not call `drawio_check`)** — ";
  if (!cli.available) {
    return label + rendererUnavailable(cli) +
      " Still author and validate the `.drawio` XML, share the recovery guidance and the source path, and skip conversion, layout, previews, visual review, and exports. Report rendered checks as unverified; do not use an external service.";
  }
  return `${label}draw.io ${cli.version ?? "?"} at \`${cli.binary ?? "?"}\`. ${rendererFeatures(cli)}`;
}

function referenceSection(title: string, path: string, content: string | null): string[] {
  if (content === null) {
    return [`## Reference: ${title}`, "", `Could not be pre-loaded — read \`${path}\` before relying on it.`, ""];
  }
  return [`## Reference: ${title} (pre-loaded from \`${path}\`)`, "", content.trim(), ""];
}

/**
 * Builds the message the `/drawme` command injects to drive the diagram
 * workflow. It steers the model through authoring, deterministic validation,
 * a gated multi-pass visual review, and autonomous final export — once
 * started, the run never pauses for human input. The reader brief supplies
 * the question and viewing width for the fixed review passes (fit/sizing →
 * element placement → connections → holistic typography, semantics, and
 * regression). Each pass answers explicit questions on its own preview and
 * must be clean before the next starts. Findings go into a numbered ledger
 * naming the affected cells, and every visual fix needs a fresh preview.
 * Compare it with a previous image only when the tool reports one is comparable
 * and the review conditions match.
 * The CLI check result and the topic references are embedded, so no
 * upfront tool calls or file reads are needed; only the rarely needed
 * troubleshooting reference stays on-demand. The preview tool result states
 * whether the review image is attached, so the review instructions branch on
 * that signal rather than assuming vision.
 */
export function drawmeWorkflow(description: string, refDir: string, cli: DrawioInfo, refs: WorkflowReferences): string {
  const quoted = description.replaceAll("\n", "\n> ");
  const canSelectPage = supportsPageIndex(cli.version);
  const previewPages = !cli.available ? "" : canSelectPage
    ? " Every preview renders a single page, so for a multi-page file, export one preview per page with `pageIndex` and review every page (page-suffixed names, e.g. `<name>.review-p2-fit.png`)."
    : ` Omit \`pageIndex\` to preview the first page when it is in scope. Visually reviewing later pages requires draw.io ${INDEX_MIN} or later; review those pages structurally, report them as not visually reviewed, and never substitute page 1 for a later page.`;
  const finalPages = !cli.available ? "" : canSelectPage
    ? " A final export renders a single page: for a multi-page file, export each page with `pageIndex` and a distinct `output` per page and format."
    : ` Without \`pageIndex\`, export only the first page if it is in scope. Do not substitute the first page for a requested later page; report what could not be exported and advise upgrading to draw.io ${INDEX_MIN} or later.`;
  const canConvert = cli.available && cli.supportsMermaid;
  const mermaidPlanning = canConvert
    ? " If it is a standard type with no custom styling, prefer concise Mermaid converted with `drawio_from_mermaid`; see the Mermaid authoring reference below."
    : "";
  return [
    "# DrawMe — create a diagram",
    "",
    "The user asked for this diagram:",
    "",
    `> ${quoted}`,
    "",
    "Produce a `.drawio` file and export it if the renderer is available, following the workflow below. For anything that touches the draw.io CLI, use the DrawMe tools — do NOT shell out to `drawio` yourself. The references at the end of this message are already loaded: do not re-read those files.",
    "Rendering is local, but the request and any attached preview or storyboard enter Pi’s model context and may be sent to a configured hosted provider. An exported file path alone does not mean an image was attached.",
    "",
    cliStatus(cli),
    "2. **Plan** — before authoring, write a reader brief. Infer the audience from the request, state one reader question, name the view's type and scope, and identify the relationship that answers it where applicable: named source → target, purpose or action, and any relevant condition. Record the intended display width in pixels from the request or destination; if unknown, state an assumption for this run and continue without asking. This is a review width, not a canvas size or a final export setting.",
    "   Clarify scope and meaning before arranging cells: title the view with its type and scope, group peers by responsibility, and label ambiguous relationships with the action. For C4, use the requested level or infer the one the audience needs; retain ER keys and cardinality and sequence message order. Choose shapes and layout direction (LR or TB). Plan generous spacing (200–350px between shapes) and do NOT fix page dimensions up front: the canvas is fitted to the finished content later with `drawio_fit_canvas`. For a specific type (ERD, UML class, sequence, C4, architecture, ML/DL, flowchart, SysML, BPMN, network, swimlane), follow the diagram-types reference below. Pick one style preset from the style presets reference below: Light unless the user explicitly asks for a dark theme or for multiple colors (Dark, Multi-color, or both). Never choose Dark or Multi-color on your own. Set the theme's page background and use its colors, edge styles, and typography for every cell; take only structural style keys from the diagram-types reference, not its colors. If the request asks for movement, plan an animated SVG: a `drawio_animate` motion story (entrances, connector draw-ins, travelling dots, highlights, dimming) following the preset reference's motion design section, persistent connector flow for continuous direction, or both; use a portable page sequence only when draw.io's own viewer must play the animation. Also plan a static PNG fallback unless the user explicitly asks for SVG only." +
      mermaidPlanning,
    "3. **Author** — for hand-written XML, follow the XML authoring reference below. Keep XML uncompressed; never reuse ids `0`/`1`; give every edge `<mxGeometry relative=\"1\" as=\"geometry\"/>`; use `drawio_shapesearch` rather than guessing exact vendor/UML/BPMN/cloud styles. For animation, author the complete static diagram first and add motion afterwards with `drawio_animate`; do not hand-write page animation JSON for effects it covers. Connector flow stays in edge styles. Never hide a cell with `visible=0` when the animation needs to reveal it. For large graphs (>~15 nodes), hand-write nodes and use `drawio_layout` only if the CLI supports it. Size boxes for the text they contain and space elements generously, then run `drawio_fit_canvas` after authoring — and again after any Mermaid conversion or layout — so the page wraps the finished content with a comfortable margin. Treat every write, edit, Mermaid conversion, layout, and canvas-fit result as a source edit.",
    "4. **Validate after every source edit** — call `drawio_validate` immediately after authoring and after every later XML edit, Mermaid conversion, or layout operation. Fix all errors before previewing. An incomplete report is not clean: address the reported limit or read/parse problem and validate again before proceeding. Every warning must be either fixed or recorded explicitly as reviewed and acceptable with a reason; unresolved or unreviewed warnings block final export. For animated SVG, unsupported page effects are blocking rather than acceptable because final animation verification will reject them.",
    "5. **Visual review — three focused passes, then a holistic confirmation** — with the CLI available, run this once authoring and validation are clean. For each pass, call `drawio_export` with `mode: \"preview\"` and `width` set to the recorded display width in pixels." +
      previewPages + " The result text states whether the preview image is attached; follow the matching path for each preview:",
    "   - **Image attached** — inspect the whole page displayed at that width, not a crop or enlargement. Verify the actual viewing width: preview bounds, aspect ratio, or attachment display may constrain it. If that view is unavailable, mark intended-size legibility as unverified and do only the checks the image supports. Run the four passes below in order. Do not start the next pass until every finding of the current one is verified **fixed** in a fresh render or explicitly accepted with a reason. For each pass: export its preview, write a structured critique that hunts for defects — do not summarize or admire the diagram — answer the pass's questions explicitly (a bare \"yes\" is not an answer; point at the evidence in the image), and record findings in one numbered ledger kept for the rest of the run: `F1, F2, …: pass / severity / affected cell ids / what is visibly wrong and where in the image / planned fix` (use the XML authoring reference's defect→fix recipes without overriding theme or notation).",
    "     1. **Pass 1 — fit and sizing** (`<name>.review-fit.png`) answers: does the diagram fit its page, and does the canvas or any element need resizing? Check label legibility at the intended display width: flag labels that are cramped, clipped, or too small to read. Also look for uneven margins, excess empty space, and content touching a page edge. Size boxes for their text before fitting the canvas. Tighten excess canvas with `drawio_fit_canvas`, simplify the layout, or split it across pages if needed; never treat \"too small to tell\" as a pass.",
    "     2. **Pass 2 — element placement** (`<name>.review-layout.png`) answers: is every element positioned correctly, and is there a visibly better arrangement? If the title, scope, grouping, or relationship meaning is unclear, fix the content before rearranging it. Align peers in the main reading direction and leave corridors between groups for connectors and labels. Look for touching or overlapping shapes, labels overlapping each other, lines or unrelated shapes, children outside their container or crowding its title, and placement that makes related elements hard to follow. Move elements to fix those problems, not just to make the view symmetric.",
    "     3. **Pass 3 — connections** (`<name>.review-connectors.png`) answers: is every connection correct, cleanly routed, and, when it helps the reader without changing notation, anchored to the middle of the element side it faces wherever possible? Put traceability before symmetry or bend count. Read the named relationship from the render: trace its source → target direction and read the action and any condition before consulting the source, then check the answer against the request and the graph. Trace every edge from source to target and check direction and label. Look for floating endpoints, hidden arrowheads, routes through unrelated shapes, stacked parallel edges, labels too close to lines or struck through, and crossings a free corridor could remove.",
    "       Use `drawio_validate` anchor warnings as review hints, but preserve meaningful anchors such as ER row-level terminals. Where the render confirms an anchor problem and notation permits it, re-pin an exit or entry to the suggested facing side. Separate parallel paths or adjust waypoints before moving good endpoints; prefer a bend over crossing an unrelated box. If node order interleaves branches and native layout is supported, compare layered placement on a copy of hand-authored XML only; never relayout an already placed Mermaid import. Inspect the render of the saved editable result. An unchecked auto-route warning is not a detected crossing or a clean route. Treat predicted route-throughs as hints to inspect in the render, not as painted defects; identify any routes still unchecked.",
    "     4. **Pass 4 — typography, semantics, and regression** (`<name>.review.png`) is the holistic confirmation. Read every label word for word, including the smallest meaningful label at the recorded width. A label you cannot fully read at that size is a finding. Confirm that the render answers the reader's question and preserves the requested components, relationships, directions, and conditions. Check hierarchy through type size and weight. Make roles distinguishable without hue: pair color with a name, shape, or line pattern, and check the legend. Check text and essential strokes against their actual backgrounds, including muted text and secondary arrows. Use 4.5:1 for ordinary text, 3:1 for qualifying large text (at least 24 CSS px normal or about 18.67 CSS px bold at reading size), and 3:1 for essential graphics against each adjacent color where applicable. These are design references: do not invent measured ratios from the image or claim conformance.",
    "       Apply the type's `Review:` checklist from the diagram-types reference and re-check passes 1–3 for regressions. For animation, cross-check the sequence order, cell ids, durations, direction, loop setting, and reduced-motion/static fallback structurally; the PNG preview is intentionally static and must not be presented as temporal playback proof. Use the `drawio_animate` storyboard, if attached, to check motion order and visibility after this pass. Record findings for each page in the final report; a transcript attachment is not a retained file.",
    "   - **Image NOT attached** — skip the visual passes for that page or preview, including when the model cannot view images or its support is unknown. Do not describe or judge renders; review structurally by cross-checking `drawio_validate` findings and a `drawio_explain` read-back against the user's request. State plainly that rendered inspection was skipped and that legibility, contrast, and painted routing are unverified. Share the final export path for the user to view when available.",
    "6. **Fix and verify before the next pass** — edit one implicated element or rule at a time. Save the editable source, validate with `drawio_validate`, then request a replacement of the same pass preview on the same page (if selectable) using `drawio_export` with `mode: \"preview\"` and `width` set to the same recorded display width. Inspect the attached whole page at that width, not an enlargement; if that view is unavailable, mark intended-size legibility as unverified. If no image is attached, use the structural-only branch.",
    "   Compare only when the result reports a comparable prior attachment still in context and both views have the same viewing size, content, theme, renderer, fonts, and format. Otherwise inspect the fresh image against the written finding without claiming a before/after improvement. Compare validation scores only for complete variants of the same graph; keep through/crossing/overlap/anchor counts distinct from rendered observations and judge content edits against the request, not against a different graph's score.",
    "   Record a verdict — **fixed** (the defect is gone in the new render), **not fixed** (still visible), or **regressed** (the edit introduced a new defect; log it as a new numbered finding). Never mark a finding fixed because the XML changed — only because the new image shows it fixed at the size needed to judge it. Keep a visual change only when it addresses the reading difficulty without losing facts or notation or introducing a new reading defect. When elements overlap, are cramped, clipped, or short on margin, never shrink or squeeze elements to fit the page — size them for text or move them apart, then refit with `drawio_fit_canvas`. When reviewing attached images, a pass is complete only when all of its findings are fixed or explicitly accepted, and every pass must be complete before final export. If the correction limit is reached mid-pass, finish the remaining passes as inspection-only and report their findings as unresolved.",
    "   Preview cleanup is process-local: a successful preview or final export may retire tracked preview files for this source, including other pages. It does not reconstruct tracking after restart. A file being removed or replaced tells you nothing about whether an earlier attachment is still in context. Report cleanup warnings; do not delete previews yourself or promise that their paths remain.",
    `7. **Correction limit** — pass inspection previews (the first preview of each pass) do not count against the limit. Across the whole review, allow at most ${AUTOMATIC_CORRECTION_LIMIT} correction retries; one retry is one targeted source-edit → \`drawio_validate\` → replacement-preview cycle, whatever its verdict. Count retries explicitly. If the limit is reached with a finding unresolved, stop automatic editing, keep the best validated state, and continue to final export — name the unresolved finding, its pass, and its last verdict plainly in the final report instead of looping or waiting for input.`,
    "8. **No human gate** — the run is fully autonomous: once started, never pause to ask for approval, confirmation, or feedback. Once review is complete, proceed directly to final export if the CLI is available. Where rendered inspection is unavailable, complete structural review without waiting for an image. If the user interrupts with feedback mid-run, append it to the ledger as new numbered findings: targeted edit, validate, verify the relevant pass preview and a fresh pass-4 holistic preview with the same width and evidence rules, then continue to export.",
    "9. **Final export** — with the CLI available, immediately after review (including any inspection-only passes at the correction limit), call `drawio_export` with `mode: \"final\"` for each requested format (default PNG; SVG/PDF/JPG on request). Do not carry the review width into final export unless requested for the deliverable. When motion was requested, use `drawio_animate` with the planned steps; to reuse stored DrawMe motion, give it `input` and omit `steps`. Use at most 200 steps; hold, stagger, and wait duration are 0–60000 ms, visual duration is greater than 0 and at most 60000 ms, and the timeline before hold is at most 300000 ms. A dimmed visible cell can fade back in; a fully visible cell cannot enter again. " +
      `The storyboard samples up to ${MAX_STORYBOARD_FRAMES} visual batch ends, keeping first and last; parallel steps share a frame and waits alone add no frame. If attached, check the storyboard frame by frame against the planned story; if not, check the step order structurally and report its file path without claiming inspection. When a frame shows the wrong order or visibility, fix the steps and call again (each retry counts against the correction limit). ` +
      "For a page whose only motion is connector flow or a native page sequence, call `drawio_export` with `animated: true` and `format: \"svg\"` instead. Read the result and report animation as successful only when it says `Animation verified`. Also export the planned static PNG fallback unless the user requested SVG only. Animated mode never supports preview, PNG, PDF, or JPG." +
      finalPages + " Report the `.drawio` source and every final path, whether animation verification passed, retained reviewed warnings, any unresolved finding from the correction limit, and cleanup warnings. Name any skipped rendered checks or pages and where intended-size legibility is unverified. For web publication, provide a short identification of the diagram and a text account of the essential relationships using the user's terminology. Offer `drawio_open` for fine-tuning afterwards.",
    "",
    "Failure handling: several DrawMe tools report failures as a text result beginning with `Export failed:`, `Animate failed:`, `Fit canvas failed:`, `Mermaid conversion failed:`, `Layout failed:`, `Explain failed:`, or `Open failed:` rather than a tool error — always read the result text and treat those as failures. If export fails, read `" +
      refDir +
      "/troubleshooting.md` (the one reference kept on-demand). If the CLI lacks Mermaid or layout support, hand-author and place the XML instead; keep validation, pass-based review, and final exports when the renderer is available.",
    "",
    "---",
    "",
    "# Packaged references (pre-loaded — do not re-read these files)",
    "",
    ...referenceSection("diagram types", `${refDir}/diagram-types.md`, refs.diagramTypes),
    ...referenceSection("XML authoring", `${refDir}/xml-authoring.md`, refs.xmlAuthoring),
    ...referenceSection("style presets", `${refDir}/style-presets.md`, refs.stylePresets),
    ...(canConvert ? referenceSection("Mermaid authoring", `${refDir}/mermaid-authoring.md`, refs.mermaidAuthoring) : []),
  ].join("\n");
}
