# DrawMe testing

Run these checks from the repository root after installing the locked dependencies. See the [contributor guide](https://github.com/senad-d/DrawMe/blob/main/CONTRIBUTING.md#the-validation-gate) for the required merge gate.

| Check | Command | Coverage |
| --- | --- | --- |
| Bundled asset integrity | `npm run check:golden` | SHA-256 baseline for relative paths and file content under `assets/`. |
| Lint | `npm run lint` | Runs the type, ESLint, and formatting checks below in order. |
| Type checking | `npm run typecheck` | TypeScript in `src/` and `tests/`, without emitting files. |
| ESLint | `npm run lint:eslint` | TypeScript and JavaScript covered by `eslint.config.js`; fails on warnings. |
| Formatting | `npm run format:check` | LF endings, trailing whitespace, final newlines, and JSON syntax in the files selected by `scripts/format-check.mjs`. |
| PNG unit tests | `npx vitest run tests/png.test.ts` | PNG metadata, chunk validation, and repair. |
| Registered authoring contracts | `npx vitest run tests/integration.test.ts tests/documented-contracts.test.ts -t "registered offline source-to-view workflow\|registered diagram purpose guide\|gated multi-pass"` | Offline `/drawme` journey, delivered guidance, and packaged references. |
| Native renderer tests | `npx vitest run tests/integration-native.test.ts tests/native-artifacts.test.ts` | Preview and final exports, artifact contents, Mermaid conversion, and layout against the installed draw.io renderer. |
| Package inventory | `npm run pack:dry-run` | Lists files npm would ship without writing a tarball. |
| Package contents | `npm run check:pack` | Checks required and forbidden files and the local runtime import graph against the npm package manifest. |

Native cases can skip when the renderer or the required capabilities are unavailable. See the [renderer requirements](../README.md#requirements-and-compatibility) and check the test output before counting these cases as exercised.
