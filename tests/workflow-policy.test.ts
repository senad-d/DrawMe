import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Step {
  id?: string;
  uses?: string;
  run?: string;
  shell?: string;
  env?: Record<string, string>;
  with?: Record<string, string | boolean>;
  if?: string;
  "continue-on-error"?: boolean;
}

interface Job {
  steps: Step[];
  needs?: string | string[];
  environment?: string;
  permissions?: Record<string, string>;
  strategy?: { matrix: Record<string, string[]> };
  "runs-on": string;
  if?: string;
  "continue-on-error"?: boolean;
}

interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
}

function readWorkflow(name: string): Workflow {
  return parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8")) as Workflow;
}

let windowsBash: string | undefined;

function bashExecutable(): string {
  if (process.platform !== "win32") return "bash";
  if (windowsBash) return windowsBash;
  // Use Git for Windows (preinstalled on windows-latest), not the system WSL bash.exe launcher.
  const where = spawnSync("where.exe", ["git.exe"], { encoding: "utf8", timeout: 2_000 });
  const bash = where.stdout?.trim().split(/\r?\n/).filter(Boolean)
    .flatMap((git) => ["../bin/bash.exe", "../../bin/bash.exe"].map((path) => resolve(dirname(git), path)))
    .find(existsSync);
  if (!bash) throw new Error("Git Bash is required to exercise the release guard on Windows; put Git for Windows on PATH");
  windowsBash = bash;
  return bash;
}

const release = readWorkflow("publish");
const { validate, publish } = release.jobs;
const guard = validate.steps[0];
const commit = "${{ github.sha }}";

function expectPinnedCheckout(step: Step) {
  expect(step.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
  expect(step.with?.ref).toBe(commit);
}

function expectNormalSuccessPath(scope: Job | Step) {
  expect(scope.if).toBeUndefined();
  expect([undefined, false]).toContain(scope["continue-on-error"]);
}

describe("release workflow policy (no dispatch)", () => {
  it("runs the actual case-sensitive full-ref guard before checkout or any repository code", () => {
    expect(guard.uses).toBeUndefined();
    expect(guard.shell).toBe("bash");
    expect(guard.env).toEqual({
      DEFAULT_BRANCH: "${{ github.event.repository.default_branch }}",
      CURRENT_REF: "${{ github.ref }}",
    });
    expect(guard.run).toBeTruthy();
    expectNormalSuccessPath(guard);
    expectPinnedCheckout(validate.steps[1]);
  });

  it.each([
    ["exact default branch", "release/Stable", "refs/heads/release/Stable", 0],
    ["same-named tag", "release/Stable", "refs/tags/release/Stable", 1],
    ["another branch", "release/Stable", "refs/heads/another", 1],
    ["case-only branch variant", "release/Stable", "refs/heads/release/stable", 1],
    ["unqualified branch name", "release/Stable", "release/Stable", 1],
    ["empty default", "", "refs/heads/", 1],
  ])("preflight status for %s", (_name, DEFAULT_BRANCH, CURRENT_REF, status) => {
    if (!guard.run) throw new Error("Release workflow has no runnable first-step guard");
    const result = spawnSync(bashExecutable(), ["--noprofile", "--norc", "-eo", "pipefail", "-c", guard.run], {
      env: { DEFAULT_BRANCH, CURRENT_REF }, encoding: "utf8", timeout: 2_000,
    });
    if (result.error) throw result.error;
    const output = result.stdout + result.stderr;
    expect(result.status, output).toBe(status);
    if (status !== 0) {
      expect(output).toContain("must run from the exact default branch ref");
      expect(output).toContain(CURRENT_REF);
    }
  });

  it("grants publish authority only after successful read-only validation of the same commit", () => {
    expect(Object.keys(release.jobs).sort()).toEqual(["publish", "validate"]);
    expect(release.permissions).toEqual({});
    expect(validate.environment).toBeUndefined();
    expect(validate.permissions).toEqual({ contents: "read" });
    expect(publish.environment).toBe("npm");
    expect(publish.permissions).toEqual({ contents: "write", "id-token": "write" });
    expect([publish.needs].flat()).toEqual(["validate"]);
    for (const job of [validate, publish]) {
      expectNormalSuccessPath(job);
      for (const step of job.steps) {
        expectNormalSuccessPath(step);
        if (step.uses) expect(step.uses).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
      }
      const checkouts = job.steps.filter((step) => step.uses?.startsWith("actions/checkout@"));
      expect(checkouts).toHaveLength(1);
      expectPinnedCheckout(checkouts[0]);
    }
    expect(validate.steps[1].with?.["persist-credentials"]).toBe(false);
    expectPinnedCheckout(publish.steps[0]);
    expect(validate.steps.map((step) => step.run).filter((run) => run?.startsWith("npm ")).slice(-2))
      .toEqual(["npm ci --ignore-scripts", "npm run validate"]);
    const privilegedCommands = publish.steps.map((step) => step.run).join("\n");
    expect(privilegedCommands).not.toMatch(/^\s*npm\s+(?:ci|run(?:-script)?|test)\b/m);
    expect(privilegedCommands).toMatch(/^\s*npm install --global npm@\S+ --ignore-scripts$/m);
  });

  it("keeps metadata and uniqueness checks before provenance publish and tags only after it succeeds", () => {
    expect(Object.keys(release.on)).toEqual(["workflow_dispatch"]);
    expect(release.on.workflow_dispatch).toMatchObject({
      inputs: { "dist-tag": { required: true, default: "latest", options: ["latest", "next", "beta"] } },
    });
    const metadata = publish.steps.findIndex((step) => step.id === "package" && step.run?.includes("package.json"));
    const uniqueness = publish.steps.findIndex((step) =>
      step.run?.includes('npm view "$PACKAGE_NAME@$PACKAGE_VERSION" version') &&
      /git ls-remote .*"refs\/tags\/\$RELEASE_TAG"/.test(step.run));
    const upload = publish.steps.findIndex((step) => step.run?.startsWith("npm publish "));
    const tag = publish.steps.findIndex((step) => step.run?.includes("git tag "));
    expect(metadata).toBeGreaterThanOrEqual(0);
    expect(uniqueness).toBeGreaterThan(metadata);
    expect(upload).toBeGreaterThan(uniqueness);
    expect(tag).toBeGreaterThan(upload);
    expect(publish.steps[upload].env?.DIST_TAG).toBe("${{ inputs['dist-tag'] }}");
    expect(publish.steps[upload].run).toMatch(/^npm publish .*--provenance .*--access public .*--tag "\$DIST_TAG" .*--ignore-scripts$/);
    expect(publish.steps[tag].run).toMatch(/git tag .*"\$GITHUB_SHA"/);
    expect(publish.steps[tag].run).toContain('git push origin "refs/tags/$RELEASE_TAG"');
  });
});

it("runs the same read-only Node 24 validation gate on native Windows and Linux in pull requests", () => {
  const ci = readWorkflow("ci");
  expect(ci.on).toHaveProperty("pull_request");
  const job = ci.jobs.validate;
  expect(job.permissions ?? ci.permissions).toEqual({ contents: "read" });
  expect(job["runs-on"]).toBe("${{ matrix.os }}");
  const matrix = job.strategy?.matrix;
  expect(matrix).toEqual({ os: expect.arrayContaining(["ubuntu-latest", "windows-latest"]), node: ["24.x"] });
  expect(matrix?.os).toHaveLength(2);
  expect(job.steps.find((step) => step.uses?.startsWith("actions/setup-node@"))?.with?.["node-version"])
    .toBe("${{ matrix.node }}");
  const commands = job.steps.flatMap((step) => step.run ?? []);
  const install = commands.indexOf("npm ci --ignore-scripts");
  expect(install).toBeGreaterThanOrEqual(0);
  expect(commands.indexOf("npm run validate")).toBeGreaterThan(install);
  expectNormalSuccessPath(job);
  for (const step of job.steps) expectNormalSuccessPath(step);
});
