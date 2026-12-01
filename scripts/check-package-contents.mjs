#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const packageJson = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const extensions = Array.isArray(packageJson.pi?.extensions) ? packageJson.pi.extensions : [];
const issues = [];

if (packageJson.private === true) {
  issues.push("package.json must not set private to true");
}
if (!packageJson.keywords?.includes("pi-package")) {
  issues.push("package.json keywords must include pi-package");
}
if (!extensions.includes("./src/index.ts")) {
  issues.push("package.json pi.extensions must include ./src/index.ts");
}
if (typeof packageJson.pi?.image !== "string" || packageJson.pi.image.length === 0) {
  issues.push("package.json pi.image must provide gallery preview media");
}

const packArgs = ["pack", "--dry-run", "--json", "--ignore-scripts"];
const npmExecPath = process.env.npm_execpath;
let output;
try {
  // npm run gives us its JS entry point; no shell or quoting is needed on any platform.
  const [bin, args] = npmExecPath
    ? [process.execPath, [npmExecPath, ...packArgs]]
    : process.platform === "win32"
      ? ["cmd.exe", ["/d", "/s", "/c", ["npm.cmd", ...packArgs].join(" ")]]
      : ["npm", packArgs];
  output = execFileSync(bin, args, { cwd: ROOT, encoding: "utf8" });
} catch (error) {
  console.error("check:pack FAILED: npm pack --dry-run did not complete");
  if (error instanceof Error) console.error(error.message);
  process.exit(1);
}

let packResult;
try {
  const parsed = JSON.parse(output);
  packResult = Array.isArray(parsed) ? parsed[0] : undefined;
} catch {
  issues.push("npm pack --dry-run did not return valid JSON");
}

const packedFiles = new Set(packResult?.files?.map((file) => file.path) ?? []);

function onlyTypeSpecifiers(bindings) {
  // The Pi TS loader strips a binding list that consists entirely of type imports/exports.
  return bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) &&
    bindings.elements.length > 0 && bindings.elements.every((item) => item.isTypeOnly);
}

function localRuntimeImports(source) {
  const imports = new Set();
  function visit(node) {
    let specifier;
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (!clause?.isTypeOnly && (clause?.name || !onlyTypeSpecifiers(clause?.namedBindings))) {
        specifier = node.moduleSpecifier;
      }
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && !onlyTypeSpecifiers(node.exportClause)) {
      specifier = node.moduleSpecifier;
    } else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)) {
      specifier = node.moduleReference.expression;
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      // Only literal dynamic imports have a determinate module path here.
      specifier = node.arguments[0];
      while (specifier && ts.isParenthesizedExpression(specifier)) specifier = specifier.expression;
    }
    if (specifier && ts.isStringLiteralLike(specifier) && /^\.{1,2}(?:\/|$)/.test(specifier.text)) {
      imports.add(specifier.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return imports;
}

const resolutionOptions = {
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  module: ts.ModuleKind.ESNext,
  resolveJsonModule: true,
};
const runtimeHost = {
  ...ts.sys,
  fileExists: (name) => !/\.d\.[cm]?ts$/i.test(name) && ts.sys.fileExists(name),
};
const visited = new Set();
function checkRuntimeFile(fileName) {
  const relativeName = relative(ROOT, fileName);
  const file = relativeName.split(sep).join("/");
  if (!file || isAbsolute(relativeName) || file === ".." || file.startsWith("../")) {
    issues.push(`runtime module must be inside the package: ${file || "."}`);
    return;
  }
  if (visited.has(file)) return;
  visited.add(file);
  if (!packedFiles.has(file)) issues.push(`runtime package file is missing: ${file}`);
  const text = runtimeHost.fileExists(fileName) ? ts.sys.readFile(fileName) : undefined;
  if (text === undefined) {
    issues.push(`could not read runtime module: ${file}`);
    return;
  }
  if (file.endsWith(".json")) return;

  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest);
  for (const specifier of localRuntimeImports(source)) {
    const { resolvedModule } = ts.resolveModuleName(specifier, fileName, resolutionOptions, runtimeHost);
    if (resolvedModule) {
      checkRuntimeFile(resolvedModule.resolvedFileName);
    } else {
      issues.push(`could not resolve local runtime import ${JSON.stringify(specifier)} from ${file}`);
    }
  }
}

for (const entry of extensions) {
  if (typeof entry !== "string" || !entry.trim() || isAbsolute(entry)) {
    issues.push("package.json pi.extensions entries must be relative file paths");
  } else {
    checkRuntimeFile(resolve(ROOT, entry));
  }
}

const requiredFiles = [
  "package.json",
  "README.md",
  "LICENSE",
  "SECURITY.md",
  "CHANGELOG.md",
  "tsconfig.json",
  "docs/reference.md",
  "assets/data/SHAPE-INDEX-NOTICE.md",
  "assets/data/shape-index.json.gz",
  "assets/references/diagram-types.md",
  "assets/references/mermaid-authoring.md",
  "assets/references/troubleshooting.md",
  "assets/references/xml-authoring.md",
  "example/drawme-how-it-works.drawio",
  "example/drawme-installation-guide.drawio",
  "example/drawme-architecture.drawio",
  "example/drawme-validation-decision-tree.drawio",
  "example/event-driven-orders.drawio",
  "example/git-graph-example.drawio",
];

for (const file of requiredFiles) {
  if (!packedFiles.has(file)) issues.push(`required package file is missing: ${file}`);
}

const forbiddenPaths = [".env", ".github/", ".pi/", "coverage/", "node_modules/", "tests/"];
for (const file of packedFiles) {
  if (forbiddenPaths.some((path) => file === path || file.startsWith(path))) {
    issues.push(`forbidden package file is present: ${file}`);
  }
}

if (issues.length > 0) {
  console.error(`check:pack FAILED (${issues.length} issue(s)):`);
  for (const issue of issues) console.error(`  ${issue}`);
  process.exit(1);
}

console.log(`check:pack OK (${packedFiles.size} files)`);
