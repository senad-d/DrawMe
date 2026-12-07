import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";
import { cellReduced, cellTrack, cssText, elements, parseXml, reducedCss, storedMotion } from "./motion-artifacts";
import { boardTiles, cellByLabel, styleValue } from "./registered-board";
import {
  assertFailure, assertImage, assertTextOnly, boardInputs, digest, graph, host, journeyPage, motion, register, renderer,
  renderCount, sandbox, session, spawnMock, text, useRaster, useRendererVersion, xml, type Result,
} from "./registered-fixture";

const orders = fileURLToPath(new URL("../example/event-driven-orders.drawio", import.meta.url));

describe("registered session paths", () => {
  it("walks validate → fit → preview → final using only the calling session's same-named source", async () => {
    const pi = await register();
    const input = "same.drawio", sessionFile = join(session, input), hostFile = join(host, input);
    const hostBefore = await readFile(hostFile), before = await readFile(sessionFile);
    expect((await pi.call("drawio_validate", { input })).details).toMatchObject({ errors: [], complete: true });
    expect((await pi.call("drawio_validate", { input: hostFile })).details).toMatchObject({ errors: expect.arrayContaining([expect.stringContaining("host-only-dangling")]) });
    const copy = await pi.call("drawio_fit_canvas", { input, output: "fitted.drawio" });
    expect(copy.details).toMatchObject({ output: join(session, "fitted.drawio"), changed: true });
    expect(await readFile(sessionFile)).toEqual(before);
    expect((await pi.call("drawio_fit_canvas", { input })).details).toMatchObject({ output: sessionFile, changed: true });
    expect(await readFile(sessionFile, "utf8")).toContain('x="40"');
    expect(await readFile(hostFile)).toEqual(hostBefore);
    const r = await pi.call("drawio_export", { input, mode: "preview", embed: true });
    const pngPath = join(session, "same.preview.png");
    expect(r.details).toMatchObject({ output: pngPath, embed: false });
    assertImage(r, await readFile(pngPath));
    const final = await pi.call("drawio_export", { input, output: "review.svg", format: "svg" });
    assertTextOnly(final);
    expect(final.details).toMatchObject({ output: join(session, "review.svg"), format: "svg", imageAttached: false });
    expect(await readFile(join(session, "review.svg"), "utf8")).toContain("SessionOnly");
    expect(existsSync(pngPath)).toBe(false);
    expect(["fitted.drawio", "same.preview.png", "review.svg"].every((name) => !existsSync(join(host, name)))).toBe(true);
  });

  it("explains and opens the session document but honors an absolute host document", async () => {
    const pi = await register(), input = "same.drawio", absolute = join(host, input);
    for (const [operand, label, file] of [[input, "SessionOnly", join(session, input)], [absolute, "HostOnly", absolute]]) {
      expect(text(await pi.call("drawio_explain", { input: operand }))).toContain(label);
      expect((await pi.call("drawio_open", { path: operand })).details).toMatchObject({ opener: "open" });
      expect(spawnMock).toHaveBeenLastCalledWith("open", [await realpath(file)], expect.anything());
    }
  });

  it("anchors file-based Mermaid inputs and both implicit and explicit editable outputs", async () => {
    const pi = await register();
    const mmd = await pi.call("drawio_from_mermaid", { input: "route.mmd" });
    expect(mmd.details).toMatchObject({ output: join(session, "route.drawio") });
    expect(await readFile(join(session, "route.drawio"), "utf8")).toContain('value="SESSION"');
    const r = await pi.call("drawio_from_mermaid", { input: join(host, "route.mmd"), output: "copied.drawio" });
    expect(r.details).toMatchObject({ output: join(session, "copied.drawio") });
    expect(await readFile(join(session, "copied.drawio"), "utf8")).toContain('value="HOST"');
  });

  it("writes inline-only Mermaid to diagram.drawio in the calling session", async () => {
    const pi = await register();
    const r = await pi.call("drawio_from_mermaid", { mermaid: "flowchart LR\n INLINE-->B" });
    expect(r.details).toMatchObject({ output: join(session, "diagram.drawio") });
    expect(await readFile(join(session, "diagram.drawio"), "utf8")).toContain('value="INLINE"');
    expect(existsSync(join(host, "diagram.drawio"))).toBe(false);
  });

  it("lays out the selected session source to its sibling or an absolute output", async () => {
    const pi = await register(), input = "same.drawio", preset = "verticalFlow";
    const r = await pi.call("drawio_layout", { input, preset });
    const output = join(session, "same.layout.drawio");
    expect(r.details).toMatchObject({ output, preset });
    expect(await readFile(output, "utf8")).toContain('x="120"');
    expect(await readFile(output, "utf8")).toContain('value="SessionOnly"');
    const absolute = join(host, "absolute layout.drawio");
    expect((await pi.call("drawio_layout", { input, preset, output: absolute })).details).toMatchObject({ output: absolute });
    expect(await readFile(absolute)).toEqual(await readFile(output));
    expect(existsSync(join(host, "same.layout.drawio"))).toBe(false);
  });

  it("saves motion only on the session source and supports default and explicit SVG paths", async () => {
    const pi = await register(), input = "same.drawio", source = join(session, input);
    const hostBefore = await readFile(join(host, input));
    const r = await pi.call("drawio_animate", { input, steps: motion, storyboard: false });
    expect(r.details).toMatchObject({ source, output: join(session, "same.animated.svg"), saved: true });
    expect(await readFile(source, "utf8")).toContain("drawmeMotion");
    expect(await readFile(join(host, input))).toEqual(hostBefore);
    expect(await readFile(join(session, "same.animated.svg"), "utf8")).toContain("SessionOnly");
    const again = await pi.call("drawio_animate", { input: source, output: "motion.svg", storyboard: false });
    expect(again.details).toMatchObject({ output: join(session, "motion.svg"), saved: false });
    expect(await readFile(join(session, "motion.svg"), "utf8")).toContain("@keyframes");
  });

  it.skipIf(process.platform === "win32")("preserves POSIX symlink/.. traversal for relative and absolute operands and implicit sibling output", async () => {
    const pi = await register();
    const actual = join(sandbox, "physical"), inner = join(actual, "inner");
    await mkdir(inner, { recursive: true });
    await symlink(inner, join(session, "link"), "dir");
    const operand = "link/../traversal.drawio";
    const decoy = join(session, "traversal.drawio");
    await writeFile(decoy, graph("LexicalDecoy"));
    await writeFile(join(actual, "traversal.drawio"), graph("PhysicalSource"));
    const r = await pi.call("drawio_export", { input: operand, format: "svg" });
    expect(text(r)).toMatch(/^Exported /);
    expect(await readFile(join(actual, "traversal.svg"), "utf8")).toContain("PhysicalSource");
    expect(existsSync(join(session, "traversal.svg"))).toBe(false);
    expect(text(await pi.call("drawio_explain", { input: `${session}/${operand}` }))).toContain("PhysicalSource");
    expect(await readFile(decoy, "utf8")).toBe(graph("LexicalDecoy"));
  });
});

describe("registered schemas, commands and diagnostics", () => {
  it("enforces public width/page and shape-limit schemas without exposing height", async () => {
    const { tools } = await register();
    const exp = tools.get("drawio_export")!.parameters, animate = tools.get("drawio_animate")!.parameters;
    const search = tools.get("drawio_shapesearch")!.parameters;
    expect(exp).toHaveProperty("properties.width");
    expect(exp).not.toHaveProperty("properties.height");
    for (const [schema, key] of [[exp, "width"], [exp, "pageIndex"], [animate, "pageIndex"]] as const) {
      expect(Value.Check(schema, { input: "x", [key]: 1 })).toBe(true);
      for (const value of [0, -1, 1.9]) expect(Value.Check(schema, { input: "x", [key]: value })).toBe(false);
    }
    for (const value of [0, 1, 2]) expect(Value.Check(search, { query: "ec2", limit: value })).toBe(true);
    for (const value of [-1, 1.9]) expect(Value.Check(search, { query: "ec2", limit: value })).toBe(false);
  });

  it("rejects invalid page selections before rendering and preserves an existing destination", async () => {
    const pi = await register(), output = join(session, "previous.svg"), before = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    await writeFile(output, before);
    for (const pageIndex of [0, 1.9, 3]) {
      const r = await pi.call("drawio_export", { input: join(session, "same.drawio"), output, format: "svg", pageIndex });
      assertFailure(r, "Export failed:", /page/i);
      expect(await readFile(output, "utf8")).toBe(before);
      expect(renderCount).toBe(0);
    }
    const valid = await pi.call("drawio_export", { input: join(session, "same.drawio"), output, format: "svg", pageIndex: 2 });
    expect(text(valid)).toMatch(/^Exported /);
    expect(await readFile(output, "utf8")).toContain("PageTwoControl");
  });

  it("honors the registered shape limit and ranks exact alphanumeric titles first", async () => {
    const pi = await register(), query = "ec2";
    expect((await pi.call("drawio_shapesearch", { query, limit: 0 })).details).toMatchObject({ matches: [] });
    expect((await pi.call("drawio_shapesearch", { query, limit: 1 })).details).toMatchObject({ matches: [{ title: expect.stringMatching(/^ec2$/i) }] });
  });

  it("returns structured complete/incomplete states and representative resolved tool failures", async () => {
    const pi = await register();
    expect.soft((await pi.call("drawio_validate", { input: join(session, "same.drawio") })).details).toMatchObject({ complete: true, errors: [] });
    const large = join(session, "large.drawio");
    await writeFile(large, Buffer.alloc(8 * 1024 * 1024 + 1, 32));
    const limited = await pi.call("drawio_validate", { input: large });
    expect.soft(limited.details).toMatchObject({ complete: false, limit: "bytes" });
    expect.soft(text(limited)).toMatch(/incomplete|not complete|limit/i);
    const input = join(session, "absent.drawio");
    for (const [tool, params, prefix] of [
      ["drawio_export", { input, format: "svg" }, "Export failed:"],
      ["drawio_animate", { input }, "Animate failed:"],
      ["drawio_fit_canvas", { input }, "Fit canvas failed:"],
      ["drawio_layout", { input, preset: "verticalFlow" }, "Layout failed:"],
      ["drawio_from_mermaid", { input }, "Mermaid conversion failed:"],
      ["drawio_explain", { input }, "Explain failed:"],
      ["drawio_open", { path: input }, "Open failed:"],
    ] as const) assertFailure(await pi.call(tool, params), prefix);
  });

  it.each([["30.2.4", true], ["30.0.4", false], [undefined, false]] as const)(
    "reports the discovered capability consistently (renderer: %s)", async (fixtureVersion, capable) => {
      useRendererVersion(fixtureVersion);
      const pi = await register();
      await pi.command("drawme-check");
      expect(pi.notify).toHaveBeenCalledTimes(1);
      const [notice, severity] = pi.notify.mock.calls[0] as [string, string];
      const check = await pi.call("drawio_check", {});
      expect(check.details).toMatchObject({ available: !!fixtureVersion });
      if (fixtureVersion === undefined) {
        expect(severity).toBe("error");
        expect(notice).toMatch(/install|configure/i);
        expect(notice).not.toMatch(/\bsupported\b/i);
      } else {
        expect(severity).toBe("info");
        expect(notice).toContain(fixtureVersion);
        expect(notice).toContain(renderer);
        expect.soft(notice).toMatch(/Mermaid/i);
        expect.soft(notice).toMatch(/layout/i);
        expect.soft(notice).toMatch(capable ? /\bsupported\b/i : /unsupported|not supported|unavailable/i);
        expect.soft(check.details).toMatchObject({ supportsMermaid: capable, supportsLayout: capable });
      }
      const converted = await pi.call("drawio_from_mermaid", { mermaid: "flowchart LR\n INLINE-->B" });
      const laidOut = await pi.call("drawio_layout", { input: join(session, "same.drawio"), preset: "verticalFlow" });
      if (capable) {
        expect(text(converted)).toMatch(/^Converted /);
        expect(text(laidOut)).toMatch(/^Laid out /);
        expect(renderCount).toBe(2);
      } else {
        assertFailure(converted, "Mermaid conversion failed:");
        assertFailure(laidOut, "Layout failed:");
        expect(renderCount).toBe(0);
      }
    },
  );

  it.each([true, false])("sends exactly one follow-up when /drawme is invoked (idle: %s)", async (idle) => {
    const pi = await register(session, undefined, idle);
    await pi.command("drawme", "Map the order workflow");
    expect(pi.sendUserMessage).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Map the order workflow"), { deliverAs: "followUp" });
  });

  it("distinguishes packaged stored motion from native animations in /drawme-export help and errors", async () => {
    const pi = await register(), input = "orders.drawio";
    const file = join(session, input);
    // A mirrored source lets this case reach the stored-motion diagnostic even
    // before cwd anchoring lands. The next test independently pins cwd behavior.
    await Promise.all([copyFile(orders, file), copyFile(orders, join(host, input))]);
    const before = await readFile(file);
    const stored = storedMotion(xml(before.toString("utf8")));
    expect(Array.isArray(stored) ? stored[1] : stored).toMatchObject({ steps: expect.arrayContaining([expect.objectContaining({ effect: "travel" })]) });
    await pi.command("drawme-export", `${input} animated-svg`);
    expect(pi.notify).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Export failed:/), "error");
    const failure = String(pi.notify.mock.calls[0][0]);
    expect(failure).toMatch(/stored|DrawMe motion/i);
    expect(failure).toMatch(/drawio_animate/);
    expect(failure).toMatch(/omit(?:ting)? .*steps|without .*steps/i);
    expect(await readFile(file)).toEqual(before);
    expect(existsSync(join(session, "orders.svg"))).toBe(false);
    pi.notify.mockClear();
    await pi.command("drawme-export");
    const help = `${pi.commands.get("drawme-export")!.description}\n${String(pi.notify.mock.calls[0]?.[0])}`;
    expect(help).toMatch(/drawio_animate/);
    expect(help).toMatch(/omit .*steps|without .*steps/i);
  });

  it("keeps native animated /drawme-export working with the session's input and implicit output", async () => {
    const pi = await register(), input = "native.drawio";
    await writeFile(join(host, input), graph("HostNativeDecoy"));
    await writeFile(join(session, input), graph("SessionNative", { flow: true }));
    await pi.command("drawme-export", `${input} animated-svg`);
    const output = join(session, "native.svg");
    expect(pi.notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(output), "info");
    expect(pi.notify.mock.calls[0][0]).toMatch(/animation verified/i);
    const svg = await readFile(output, "utf8");
    expect(svg).toContain("SessionNative");
    expect(svg).toContain("prefers-reduced-motion");
    expect(existsSync(join(host, basename(output)))).toBe(false);
  });
});

const journeyInput = "journey.drawio";
const hops = ["hop1", "hop2", "hop3"];
type ConcreteStep = { effect: string; cells?: string[]; duration?: number; stagger?: number; parallel?: boolean; delay?: number };

function copyGenerated(result: Result): ConcreteStep[] {
  const steps = (result.details as { generatedSteps: ConcreteStep[] }).generatedSteps;
  expect(steps?.length, "receipt contains a concrete auto draft").toBeGreaterThan(0);
  // The model can copy JSON even when Pi projects only the text content.
  const compact = text(result).replace(/\s/g, "");
  const json = JSON.stringify(steps);
  expect(compact).toContain(json);
  return JSON.parse(compact.slice(compact.indexOf(json), compact.indexOf(json) + json.length));
}

function expectWarning(result: Result, code: string, actualMs: number, step: number | null) {
  const warnings = (result.details as { pacingWarnings: { code: string; step: number | null; actualMs: number; message: string }[] }).pacingWarnings;
  expect(warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code, actualMs, step, message: expect.any(String) })]));
  const warning = warnings.find((candidate) => candidate.code === code && candidate.step === step)!;
  expect(warning.message.trim()).not.toBe("");
  expect(text(result)).toContain(warning.message);
}

function checkEditedSvg(svg: ReturnType<typeof parseXml>, once = false) {
  const css = cssText(svg);
  const cdn = cellTrack(css, "b", "opacity");
  expect(cdn).toMatchObject({ ms: once ? 3300 : 4900, infinite: !once });
  expect(cdn.points).toEqual(expect.arrayContaining([
    expect.objectContaining({ ms: 1100, value: "0" }), // starts 200ms before the shaft arrives
    expect.objectContaining({ ms: 1600, value: "1" }),
    ...(once ? [] : [expect.objectContaining({ ms: 4700, value: "1" })]),
  ]));
  expect(cdn.points.at(-1)?.value).toBe(once ? "1" : "0");
  const translation = cellTrack(css, "b", "transform");
  expect(translation.points).toEqual(expect.arrayContaining([expect.objectContaining({ value: expect.stringMatching(/78px/) })]));
  expect(cellReduced(css, "b", "opacity")).toMatch(/^1\s*!important$/);
  expect(reducedCss(css)).toMatch(/display:\s*none\s*!important/);
  expect(elements(svg, "mask").length).toBeGreaterThan(0);
  expect(elements(svg, "script")).toHaveLength(0);

  const motion = elements(svg, "animateMotion");
  expect(motion).toHaveLength(1);
  expect(motion[0].getAttribute("calcMode")).toBe("spline");
  expect(motion[0].getAttribute("repeatCount")).toBe(once ? "1" : "indefinite");
  const mpath = elements(motion[0], "mpath")[0];
  const href = mpath?.getAttribute("href") ?? mpath?.getAttribute("xlink:href");
  const path = motion[0].getAttribute("path") ?? elements(svg, "path").find((el) => `#${el.getAttribute("id")}` === href)?.getAttribute("d");
  const points = path?.match(/-?\d+(?:\.\d+)?/g)?.map(Number);
  expect(points?.slice(0, 2), "starts at the painted source of hop 1").toEqual([100, 120]);
  expect(points?.slice(-2), "ends at the painted target of hop 3").toEqual([640, 120]);
}

function checkEditedBoard() {
  const tiles = boardTiles(boardInputs.at(-1)!);
  const times = tiles.map(({ ms }) => ms);
  expect(times).toEqual([...new Set(times)].sort((a, b) => a - b));
  expect(tiles.length).toBeLessThanOrEqual(12);
  const overlap = tiles.find(({ ms }) => ms === 1200);
  if (!overlap) throw new Error("Missing the protected overlap tile at 1.2s");
  const cdnOpacity = Number(styleValue(cellByLabel(overlap.cells, "CDN"), "opacity"));
  expect(cdnOpacity).toBeGreaterThan(0);
  expect(cdnOpacity).toBeLessThan(100);
  const mid = tiles.find(({ ms }) => ms > 2000 && ms < 3000);
  const final = tiles.at(-1);
  expect(mid, "selected travel midframe").toBeDefined();
  expect(final?.ms).toBe(3300);
  expect(styleValue(cellByLabel(mid!.cells, "Auth Service"), "strokeColor")?.toLowerCase()).toBe("#e85a4f");
  expect(styleValue(cellByLabel(final!.cells, "Auth Service"), "strokeColor")?.toLowerCase()).toBe("#334155");
  return tiles.length;
}

function editDraft(draft: ConcreteStep[]) {
  const template = (effect: string, id: string) => {
    const step = draft.find((candidate) => candidate.cells?.includes(id) && (effect === "entrance"
      ? ["fadeIn", "popIn", "slideIn"].includes(candidate.effect) : candidate.effect === effect));
    if (!step) throw new Error(`Generated motion lacks ${effect} for ${id}`);
    // Extract the selected cell from this concrete auto step; adjust the timing
    // and add the reviewer's custom distance, chain and sustained focus.
    return { ...step, cells: [id], parallel: false, delay: 0, stagger: 0 };
  };
  return [
    { ...template("entrance", "a"), duration: 500 },
    { ...template("drawIn", "hop1"), duration: 800 },
    { cells: template("entrance", "b").cells, effect: "slideIn", direction: "right", duration: 500, delay: -200, distance: 78, ease: "linear" },
    { effect: "highlight", cells: ["d"], duration: 400, sustain: true, color: "#e85a4f", glowRadius: 19 },
    { ...template("travel", "hop1"), cells: hops, duration: 1000, route: "chain" },
    { effect: "release", cells: ["d"], duration: 300 },
  ];
}

describe("registered author–review–edit motion", () => {
  it("returns copyable auto steps, saves reviewed overlap/chain/focus edits, and replays the enhanced tuple without saving", async () => {
    const pi = await register(), input = journeyInput, file = join(session, input);
    const svg = join(session, "journey.animated.svg"), board = join(session, "journey.storyboard.png");
    const schema = pi.tools.get("drawio_animate")!.parameters;
    await writeFile(file, journeyPage());

    const auto = { input, auto: true, hold: 15_000 };
    expect(Value.Check(schema, auto)).toBe(true);
    const draftResult = await pi.call("drawio_animate", auto);
    expect(text(draftResult)).toMatch(/^Animated /);
    const draft = copyGenerated(draftResult);
    expect(draftResult.details).toMatchObject({ saved: true, steps: draft.length, storyboard: board, storyboardSha256: digest(await readFile(board)) });
    expect(storedMotion(parseXml(await readFile(file, "utf8")))).toMatchObject(["drawmeMotion/2", { steps: draft }]);
    const durationMs = (draftResult.details as { durationMs: number }).durationMs;
    expect(durationMs).toBeGreaterThan(15_000);
    expectWarning(draftResult, "loop-long", durationMs, null);
    assertImage(draftResult, await readFile(board));

    const steps = editDraft(draft);
    const edit = { input, steps, hold: 1600, loopFade: 200 };
    expect(Value.Check(schema, edit)).toBe(true);
    expect(Value.Check(schema, { ...edit, steps: [{ ...steps[2], ease: "invented-curve" }] })).toBe(false);
    const edited = await pi.call("drawio_animate", edit);
    expect(text(edited)).toMatch(/^Animated /);
    expect(edited.details).toMatchObject({ saved: true, steps: steps.length, drawnConnectors: 1, travellingDots: 1, sequenceMs: 3300, durationMs: 4900 });
    expect(edited.details).not.toHaveProperty("generatedSteps");
    expectWarning(edited, "group-pause", 0, 3);
    const written = await readFile(file), storyboard = await readFile(board);
    expect(storedMotion(parseXml(written.toString("utf8")))).toMatchObject(["drawmeMotion/2", { steps, hold: 1600, loopFade: 200 }]);
    checkEditedSvg(parseXml(await readFile(svg, "utf8")));
    const frames = checkEditedBoard();
    expect(edited.details).toMatchObject({ storyboardFrames: frames, storyboardSha256: digest(storyboard) });
    expect((edited.details as { storyboardFramesTotal: number }).storyboardFramesTotal).toBeGreaterThan(frames);
    assertImage(edited, storyboard);
    expect((await pi.call("drawio_validate", { input })).details).toMatchObject({ complete: true, errors: [] });

    const priorBoards = boardInputs.length;
    const replay = await pi.call("drawio_animate", { input, storyboard: false });
    assertTextOnly(replay);
    expect(replay.details).toMatchObject({ saved: false, steps: steps.length, durationMs: 4900, travellingDots: 1 });
    expectWarning(replay, "group-pause", 0, 3);
    for (const key of ["generatedSteps", "storyboard", "storyboardSha256", "storyboardFrames", "storyboardFramesTotal"]) expect(replay.details).not.toHaveProperty(key);
    expect(boardInputs).toHaveLength(priorBoards);
    expect(await readFile(board)).toEqual(storyboard);
    expect(await readFile(file)).toEqual(written);
    checkEditedSvg(parseXml(await readFile(svg, "utf8")));

    const once = await pi.call("drawio_animate", { input, loop: false, storyboard: false });
    expect(once.details).toMatchObject({ loop: false, sequenceMs: 3300, durationMs: 3300, travellingDots: 1 });
    checkEditedSvg(parseXml(await readFile(svg, "utf8")), true);
  });

  it.each([
    ["auto plus explicit steps", { auto: true, steps: motion }, /auto.*steps|steps.*auto/i],
    ["a backwards chain", { steps: [{ effect: "travel", route: "chain", cells: [...hops].reverse() }] }, /chain.*(?:order|contigu|connect|hop)|(?:order|connect).*chain/i],
  ] as const)("rejects %s without replacing prior artifacts", async (_name, params, reason) => {
    const pi = await register(), input = journeyInput, file = join(session, input);
    const svg = join(session, "journey.animated.svg"), board = join(session, "journey.storyboard.png");
    const source = journeyPage();
    await Promise.all([writeFile(file, source), writeFile(svg, "prior SVG"), writeFile(board, "prior board")]);
    const result = await pi.call("drawio_animate", { input, ...params });
    expect(text(result).split("\n")[0]).toMatch(/^Animate failed:/);
    assertFailure(result, "Animate failed:", reason);
    expect(renderCount).toBe(0);
    expect(await readFile(file, "utf8")).toBe(source);
    expect(await readFile(svg, "utf8")).toBe("prior SVG");
    expect(await readFile(board, "utf8")).toBe("prior board");
  });

  it("leaves previous SVG, PNG and source intact when the staged board is invalid", async () => {
    const pi = await register(), input = journeyInput, file = join(session, input);
    const svg = join(session, "journey.animated.svg"), board = join(session, "journey.storyboard.png");
    await writeFile(file, journeyPage());
    expect(text(await pi.call("drawio_animate", { input, steps: motion }))).toMatch(/^Animated /);
    const paths = [file, svg, board];
    const before = await Promise.all(paths.map((path) => readFile(path)));
    useRaster(Buffer.from("invalid staged PNG"));
    const failed = await pi.call("drawio_animate", { input, steps: [{ ...motion[0], duration: 500 }] });
    assertFailure(failed, "Animate failed:", /png|invalid|signature/i);
    expect(renderCount).toBe(4); // both exports reached the board renderer
    expect(await Promise.all(paths.map((path) => readFile(path)))).toEqual(before);
  });
});
