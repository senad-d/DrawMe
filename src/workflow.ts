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
      " Still author and validate the editable `.drawio` XML. Use `drawio_explain` to check the reader's answer structurally, share the recovery guidance and the source path, and report that the render is unverified. Skip conversion, layout, previews, visual review, and exports.";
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
 * started, the run never pauses for human input. The review runs as fixed
 * passes (fit/sizing → element placement → connections → holistic typography,
 * semantics, and regression), each answering explicit questions on its own
 * preview and each required to be clean before the next starts. Findings go
 * into a numbered ledger naming the affected cells, and every fix must be
 * verified on a fresh preview rather than by trusting the XML edit. Compare
 * it with a previous image only when the tool reports one is comparable.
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
    : ` Omit \`pageIndex\` to preview the first page when it is in scope. Visually reviewing later pages requires draw.io ${INDEX_MIN} or later; report those pages as not visually reviewed.`;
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
    "Produce a `.drawio` file and export it when the renderer is available, following the workflow below. For anything that touches the draw.io CLI, use the DrawMe tools — do NOT shell out to `drawio` yourself. The references at the end of this message are already loaded: do not re-read those files.",
    "Rendering is local, but the request and any attached preview or storyboard enter Pi’s model context and may be sent to a configured hosted provider. An exported file path alone does not mean an image was attached.",
    "",
    cliStatus(cli),
    "2. **Plan** — before authoring, state the subject, intended audience, a concrete reader question, the expected trace (source → destination, action or condition), and the intended display width from the request or delivery context. If any of these are unspecified, state a reasonable assumption for this diagram and proceed without asking. Choose the facts, notation, diagram type, shapes, relationships, and layout direction (LR or TB) that let the reader answer the question. Allow room for lines and labels, but do NOT fix page dimensions up front: the canvas is fitted to the finished content later with `drawio_fit_canvas`. For a specific type (ERD, UML class, sequence, C4, architecture, ML/DL, flowchart, SysML, BPMN, network, swimlane), follow the diagram-types reference below. Pick one style preset from the style presets reference below: Light unless the user explicitly asks for a dark theme or for multiple colors (Dark, Multi-color, or both). Never choose Dark or Multi-color on your own. Set the theme's page background and use its colors, edge styles, and typography for every cell; take only structural style keys from the diagram-types reference, not its colors. If the request asks for movement and the renderer is available, plan an animated SVG: a `drawio_animate` motion story (entrances, connector draw-ins, travelling dots, highlights, dimming) following the preset reference's motion design section, persistent connector flow for continuous direction, or both; use a portable page sequence only when draw.io's own viewer must play the animation. Also plan a static PNG fallback unless the user explicitly asks for SVG only." +
      mermaidPlanning,
    "3. **Author** — title the view with its type and scope, group peers by responsibility, and label ambiguous arrows with the action in the direction shown. Use the C4 level the audience needs; retain ER keys and cardinality, sequence order, and all requested facts. Keep individual native cells editable. For hand-written XML, follow the XML authoring reference below. Keep XML uncompressed; never reuse ids `0`/`1`; give every edge `<mxGeometry relative=\"1\" as=\"geometry\"/>`; use `drawio_shapesearch` rather than guessing exact vendor/UML/BPMN/cloud styles. For animation, author the complete static diagram first and add motion afterwards with `drawio_animate`; do not hand-write page animation JSON for effects it covers. Connector flow stays in edge styles. Never hide a cell with `visible=0` when the animation needs to reveal it.",
    "   Use `drawio_layout` only for rough placement on hand-authored XML when the CLI supports it, with a supported preset. Never apply a second layout after Mermaid conversion. Do not supply arbitrary native layout settings or import native styles wholesale. Size boxes for their text and space elements generously, then run `drawio_fit_canvas` after authoring — and again after any Mermaid conversion or layout — so the page wraps the content with a comfortable margin. Treat every write, edit, Mermaid conversion, layout, and canvas-fit result as a source edit.",
    "4. **Validate after every source edit** — call `drawio_validate` immediately after authoring and after every later XML edit, Mermaid conversion, or layout operation, and after canvas fitting. Fix all errors before previewing. An incomplete report is not clean: address the reported limit or read/parse problem and validate again before proceeding. Every warning must be either fixed or recorded explicitly as reviewed and acceptable with a reason; unresolved or unreviewed warnings block final export. For animated SVG, unsupported page effects are blocking rather than acceptable because final animation verification will reject them. Validation is structural evidence, not proof of what draw.io renders or what a reader can understand.",
    "5. **Visual review — three focused passes, then a holistic confirmation** — with the renderer available and validation clean, export previews with `drawio_export` mode `\"preview\"` and use `width` to target the planned reading size." +
      previewPages + " The result text states whether the preview image is attached; follow the matching path:",
    "   - **Image attached** — inspect the attachment at the intended display width. A requested width does not prove the actual viewing size; export limits or display scaling can change it. If the width cannot be assessed, use `drawio_validate` and `drawio_explain` to check the facts, and report readability at that width as unverified. Run the four passes below in order, limiting findings and verdicts to what you can actually inspect. Do not start the next pass until every finding of the current one is verified **fixed** in a fresh render or explicitly accepted with a reason. For each pass: export its preview, write a structured critique that hunts for defects — do not summarize or admire the diagram — answer the pass's questions explicitly (a bare \"yes\" is not an answer; point at the evidence in the image), and record findings in one numbered ledger kept for the rest of the run: `F1, F2, …: pass / severity / affected cell ids / what is visibly wrong and where in the image / planned fix` (pick fixes from the defect→fix recipes in the XML authoring reference). The critique's job is to narrow every problem down to specific cells so the fix step can be surgical.",
    "     1. **Pass 1 — fit and sizing** (`<name>.review-fit.png`) answers: does the diagram fit its page, and does the canvas or any element need resizing? Hunt: content touching or crossing a page edge; uneven margins or excessive empty space; labels that touch or cross borders, clip, or are too small at the intended size. Grow text boxes before fitting the canvas. Tighten excess margin, simplify the layout, or split the view if needed without dropping requested facts. Never treat \"too small to tell\" as a pass.",
    "     2. **Pass 2 — element placement** (`<name>.review-layout.png`) answers: is every element positioned correctly, and is there a visibly better arrangement? Hunt: overlapping shapes and labels, labels obscured by lines, misaligned peers, crowded containers, or misplaced groups that obscure responsibility or break the planned trace. Align peers along the reading direction and reserve channels for lines and labels. Move elements only to resolve a named placement problem; when endpoints are well placed, leave them and assess the route in pass 3. Preserve unaffected geometry.",
    "     3. **Pass 3 — connections** (`<name>.review-connectors.png`) answers: is every connection correct, cleanly routed, and anchored to the middle of the element side it faces wherever possible? Follow the planned trace from the image: read the actual source, destination, arrow direction, and action or condition before checking the plan. Trace every edge from source to target and check its terminals, direction, and label against the plan. Record ambiguity, wrong turns, and visible through-box routes in the ledger. Hunt for floating endpoints, hidden arrowheads, stacked parallel lines, obstructed labels, and avoidable crossings. Pin `exitX`/`exitY`/`entryX`/`entryY` to facing sides, spreading anchors when several edges share one side.",
    "       Heed `drawio_validate` anchor warnings literally: re-pin an exit or entry to the suggested facing side before adding waypoints. An unchecked auto-route is not a measured crossing or proof of a clean route. Treat predicted route-through observations as hints to inspect, not proof of the rendered path. With good endpoints, try local parallel-edge separation, anchor adjustments or waypoints before moving nodes. Prefer a bend around a box rather than a straight route through an unrelated box. Only if branch order causes interleaving, compare layered ordering on an XML copy (see step 6); do not relayout Mermaid output.",
    "     4. **Pass 4 — typography, semantics, and regression** (`<name>.review.png`) is the holistic confirmation. Read every label word for word at the intended width; record clipping or unreadable text. Re-read the reader's trace from the image, including endpoints, direction, action or condition; only then check the answer and every requested component and relationship against the requested facts. Check grouping and that the legend matches the cues used; check contrast on actual adjacent backgrounds, including muted text and secondary arrows. Use type size and weight for hierarchy and pair role colors with a name, shape or line pattern, keeping the requested theme. Apply the type's `Review:` checklist and re-check passes 1–3 for regressions. For animation, cross-check the sequence order, cell ids, durations, direction, loop setting, and reduced-motion/static fallback structurally; the PNG preview is intentionally static and must not be presented as temporal playback proof. Use the `drawio_animate` storyboard, if attached, to check motion order and visibility after this pass. Record the findings for each page in the final report; a transcript attachment is not a retained file.",
    "   - **Image NOT attached** — if the current model cannot view images, support is unknown, or a usable preview is unavailable, skip the visual passes. Do not describe or judge renders; review structurally by cross-checking `drawio_validate` findings and a `drawio_explain` read-back against the user's request. State plainly that rendered inspection was skipped and readability is unverified; share the final export path if available.",
    "6. **Fix and verify before the next pass** — choose the remedy by the reader's difficulty: fix unclear or wrong content or notation first; if a connection is lost, fix its path; if a label or role is hard to distinguish at delivery size, fix legibility. Use targeted source edits that preserve the requested theme, editable cells, hierarchy, terminals, labels, styles, motion, and unaffected geometry and pages except where a specific correction requires a change. After each edit, validate, then re-export the same pass preview on the page the finding is on, if the renderer can select it. Compare at each addressed location only if the result reports a comparable prior attachment still in context; otherwise inspect the fresh image against the written findings without claiming a before/after comparison. Record a verdict — **fixed** (the defect is gone in the new render), **not fixed** (still visible), or **regressed** (the edit introduced a new defect; log it as a new numbered finding). Never mark a finding fixed because the XML changed — only because the new image shows it fixed. When elements overlap, are cramped, clipped, or short on margin, never shrink or squeeze elements to fit the page — move them apart, then run `drawio_fit_canvas` to enlarge the canvas around them. For rendered review, a pass is complete only when all findings are fixed or explicitly accepted with a reason, and every pass must be complete before final export except at the retry limit. If the correction limit is reached mid-pass, finish the remaining passes as inspection-only and report their findings as unresolved.",
    "   Compare layout alternatives only with complete validation of the same graph; hold content, notation, theme, page and render settings (including intended width) fixed. Keep the validated original and trial geometry on a copy, using the same working source path for the two previews. Record route-through, crossing, overlap and anchor counts separately from the rendered result. Symmetry, node count, a lower score or successful subprocess output alone do not justify rearranging the graph or claiming a reading improvement. Adopt a variant only if comparable attached renders at the intended width show a clearer answer without regressions or loss of notation; otherwise retain the original validated source. Judge content edits against the requested facts, not scores across graphs.",
    "   Preview cleanup is process-local: a successful preview or final export may retire tracked preview files for this source, including other pages. It does not reconstruct tracking after restart. A file being removed or replaced tells you nothing about whether an earlier attachment is still in context. Report cleanup warnings; do not delete previews yourself or promise that their paths remain.",
    `7. **Correction limit** — pass inspection previews (the first preview of each pass) do not count against the limit. Across the whole review, allow at most ${AUTOMATIC_CORRECTION_LIMIT} correction retries; one retry is one targeted source-edit → \`drawio_validate\` → replacement-preview cycle, whatever its verdict. Count retries explicitly. If the limit is reached with a finding unresolved, stop automatic editing, keep the best validated state, and continue to final export — name the unresolved finding, its pass, and its last verdict plainly in the final report instead of looping or waiting for input.`,
    "8. **No human gate** — the run is fully autonomous: once started, never pause to ask for approval, confirmation, or feedback. Proceed after pass 4 is clean, the correction limit was reached, or structural review is all that is available. If the user interrupts with feedback mid-run, append it to the ledger as new numbered findings: targeted edit, validate, recheck the relevant pass and take a fresh pass-4 holistic preview when an image is available, then continue to delivery.",
    "9. **Final export** — if the renderer is available, export the reviewed source state with `drawio_export` in `mode: \"final\"` for each requested format (default PNG; SVG/PDF/JPG on request). For requested motion when rendering is available, use `drawio_animate` with the planned steps; to reuse stored DrawMe motion, give it `input` and omit `steps`. Use at most 200 steps; hold, stagger, and wait duration are 0–60000 ms, visual duration is greater than 0 and at most 60000 ms, and the timeline before hold is at most 300000 ms. A dimmed visible cell can fade back in; a fully visible cell cannot enter again. " +
      `The storyboard samples up to ${MAX_STORYBOARD_FRAMES} visual batch ends, keeping first and last; parallel steps share a frame and waits alone add no frame. If attached, check the storyboard frame by frame against the planned story; if not, check the step order structurally and report its file path without claiming inspection. When a frame shows the wrong order or visibility, fix the steps and call again (each retry counts against the correction limit). ` +
      "For a page whose only motion is connector flow or a native page sequence, call `drawio_export` with `animated: true` and `format: \"svg\"` instead. Read the result and report animation as successful only when it says `Animation verified`. Also export the planned static PNG fallback unless the user requested SVG only. Animated mode never supports preview, PNG, PDF, or JPG." +
      finalPages + " Report the `.drawio` source and every final path, whether animation verification passed, retained reviewed warnings, any unresolved finding from the correction limit, and cleanup warnings. State what answer the reviewed render supports and at which width; report any unverified page, trace, or size instead of claiming success. Do not extend the verdict to a deliverable whose appearance differs from what was inspected. Offer `drawio_open` for fine-tuning afterwards.",
    "   Only when the request calls for web publication, give the publisher two things in the final response: a short identification of the diagram and a companion text description of its essential directed relationships. Do not claim format conformance or generate a sidecar.",
    "",
    "Failure handling: several DrawMe tools report failures as a text result beginning with `Export failed:`, `Animate failed:`, `Fit canvas failed:`, `Mermaid conversion failed:`, `Layout failed:`, `Explain failed:`, or `Open failed:` rather than a tool error — always read the result text and treat those as failures. If export fails, read `" +
      refDir +
      "/troubleshooting.md` (the one reference kept on-demand). If the CLI lacks Mermaid support, hand-author XML; if it lacks layout support, place XML manually. Keep validation, pass-based review, and final exports when the renderer is available.",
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
