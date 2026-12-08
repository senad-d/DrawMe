import {
  ENTRANCES, EXITS, MOTION_PACING, type PageRole, type PacingWarning, type ScheduledStep, type Timeline,
} from "./motion-contract";

type Phase = "structure" | "build" | "traffic" | "focus" | "exit";
type Roles = ReadonlyMap<string, PageRole>;
const STRUCTURE = new Set<PageRole["kind"]>(["title", "container", "lane"]);

function phaseOf(roles: Roles, { step: { effect, cells } }: ScheduledStep): Phase {
  if (effect === "travel") return "traffic";
  if (EXITS.has(effect)) return "exit";
  if (!ENTRANCES.has(effect)) return "focus";
  return cells?.every((id) => {
    const role = roles.get(id);
    return role && STRUCTURE.has(role.kind);
  }) ? "structure" : "build";
}

/** A cross-container connector is neutral, not a lane transition by itself. */
function membershipOf(roles: Roles, ids: string[]): string | null | undefined {
  const memberships = new Set<string | null>();
  for (const id of ids) {
    const role = roles.get(id);
    if (!role || role.kind === "annotation" || (role.kind === "edge" && role.containerId === null)) continue;
    memberships.add(role.containerId);
  }
  return memberships.size === 1 ? memberships.values().next().value : undefined;
}

interface Block {
  first: ScheduledStep;
  lastIndex: number;
  start: number;
  end: number;
  epoch: number;
  members: ScheduledStep[];
}

/** Parallel visual work takes the phase of its first authored step. Waits are only delimiters. */
function blocks(tl: Timeline): Block[] {
  const epochs = new Map<number, number>();
  let epoch = 0;
  for (const item of [...tl.steps].sort((a, b) => a.index - b.index)) {
    if (item.step.effect === "wait") epoch++;
    else epochs.set(item.index, epoch);
  }
  const blocks: Block[] = [];
  const latest = new Map<string, Block>();
  for (const item of tl.steps) {
    if (item.step.effect === "wait") continue;
    const epoch = epochs.get(item.index)!;
    const key = `${item.batch}:${epoch}`;
    const previous = latest.get(key);
    if (previous && item.start < previous.end) {
      if (item.index < previous.first.index) previous.first = item;
      previous.lastIndex = Math.max(previous.lastIndex, item.index);
      previous.end = Math.max(previous.end, item.end);
      previous.members.push(item);
    } else {
      const block = { first: item, lastIndex: item.index, start: item.start, end: item.end, epoch, members: [item] };
      latest.set(key, block);
      blocks.push(block);
    }
  }
  return blocks;
}

interface Range { min: number; max: number }
const outside = (ms: number, range: Range) => ms < range.min || ms > range.max;
const msText = (ms: number) => String(Number(ms.toPrecision(12)));

function advisedRange(
  code: PacingWarning["code"], step: number | null, actualMs: number, range: Range, context: string,
): PacingWarning {
  return { code, step, actualMs, message: `${context}: ${msText(actualMs)} ms; aim for ${range.min}–${range.max} ms.` };
}

interface Group {
  phase: Phase;
  member: string | null | undefined;
  epoch: number;
  last: number;
  end: number;
}

function sameGroup(group: Group, phase: Phase, member: Group["member"], block: Block): boolean {
  if (group.epoch !== block.epoch || group.phase !== phase) return false;
  // Co-occurring pieces of the build do not imply a lane change.
  return block.start < group.end || group.member === undefined || member === undefined || group.member === member;
}

/** End of the last per-cell interval that starts by the boundary (possibly still in progress). */
function occupiedUntil({ step, start, end, duration, stagger }: ScheduledStep, boundary: number): number {
  if (start > boundary) return 0;
  if (end <= boundary || stagger === 0) return end;
  // Search the arithmetic progression without allocating cell events when the board is disabled.
  let first = 0;
  let last = (step.cells?.length ?? 1) - 1;
  while (first < last) {
    const middle = Math.ceil((first + last) / 2);
    if (start + middle * stagger <= boundary) first = middle;
    else last = middle - 1;
  }
  return start + first * stagger + duration;
}

function pauseWarning(before: Group, after: Block, preceding: ScheduledStep[]): PacingWarning | null {
  // A wait can overlap either group. Only the gap in actual visual work counts.
  const busyUntil = preceding.reduce((latest, step) => Math.max(latest, occupiedUntil(step, after.start)), 0);
  const { min, max } = MOTION_PACING.pause;
  if (after.start >= busyUntil + min && after.start <= busyUntil + max) return null;
  const gap = Math.max(0, after.start - busyUntil);
  return advisedRange("group-pause", before.last, gap, MOTION_PACING.pause, `Pause after step ${before.last} before step ${after.first.index}`);
}

function groupWarnings(roles: Roles, tl: Timeline): PacingWarning[] {
  const warnings: PacingWarning[] = [];
  let group: Group | undefined;
  const preceding: ScheduledStep[] = [];
  for (const block of blocks(tl)) {
    const { first, end, epoch, lastIndex } = block;
    const phase = phaseOf(roles, first);
    const member = phase === "build" ? membershipOf(roles, block.members.flatMap(({ step }) => step.cells ?? [])) : undefined;
    if (group && sameGroup(group, phase, member, block)) {
      if (member !== undefined) group.member = member;
      group.last = Math.max(group.last, lastIndex);
      group.end = Math.max(group.end, end);
    } else {
      const warning = group ? pauseWarning(group, block, preceding) : null;
      if (warning) warnings.push(warning);
      group = { phase, member, epoch, end, last: lastIndex };
    }
    preceding.push(...block.members);
  }
  return warnings;
}

function stepWarnings({ step, index, duration, stagger }: ScheduledStep): PacingWarning[] {
  const warnings: PacingWarning[] = [];
  const context = `Step ${index} (${step.effect})`;
  if (step.effect === "drawIn") {
    if (outside(duration, MOTION_PACING.draw)) warnings.push(advisedRange("draw-duration", index, duration, MOTION_PACING.draw, context));
  } else if (ENTRANCES.has(step.effect) && outside(duration, MOTION_PACING.entrance)) {
    warnings.push(advisedRange("entrance-duration", index, duration, MOTION_PACING.entrance, context));
  }
  if ((step.cells?.length ?? 0) > 1 && stagger > 0 && outside(stagger, MOTION_PACING.stagger)) {
    warnings.push(advisedRange("peer-stagger", index, stagger, MOTION_PACING.stagger, `${context} peer stagger`));
  }
  return warnings;
}

/** Style guidance only; uses the compiled schedule and does not depend on rendering a board. */
export function pacingWarnings(roles: Roles, tl: Timeline): PacingWarning[] {
  const warnings = [...tl.steps.flatMap(stepWarnings), ...groupWarnings(roles, tl)];
  if (tl.loop) {
    if (tl.durationMs > MOTION_PACING.loopMs) {
      warnings.push({ code: "loop-long", step: null, actualMs: tl.durationMs, message: `Loop including hold: ${msText(tl.durationMs)} ms; aim for ${MOTION_PACING.loopMs} ms or less.` });
    }
    const { min, max } = MOTION_PACING.hold;
    if (tl.durationMs < tl.sequenceMs + min || tl.durationMs > tl.sequenceMs + max) {
      warnings.push(advisedRange("loop-hold", null, tl.durationMs - tl.sequenceMs, MOTION_PACING.hold, "Loop hold"));
    }
  }
  const loopOrder = Number.MAX_SAFE_INTEGER;
  return warnings.sort((a, b) => (a.step ?? loopOrder) - (b.step ?? loopOrder) || a.code.localeCompare(b.code, "en"));
}
