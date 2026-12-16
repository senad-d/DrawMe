# DrawMe

## Purpose

DrawMe is a TypeScript extension for people who want to turn plain-language descriptions into editable draw.io diagrams. It validates diagrams before they are shared and can export static images, PDFs, or animated SVGs.

## Commands

Run from the repository root. See the [project model](.mission/project.yaml) for check commands and the paths they cover.

| Task | Command |
| --- | --- |
| Install the locked dependencies | `npm ci --ignore-scripts` |
| Run one test file | `npx vitest run tests/png.test.ts` |
| Lint, type-check, and check formatting | `npm run lint` |
| Start the extension from this checkout | `npm run dev` |

## Layout

- `.github/` — CI, publishing, and contribution templates.
- [`.githooks/`](.githooks/) — pre-commit lint and PNG smoke tests.
- [`.mission/`](.mission/) — project model for the stack, ownership, and checks.
- `assets/` — bundled authoring references and vendored shape data.
- `diagrams/` — additional editable diagrams and rendered companions.
- `docs/` — extension reference and architecture diagram.
- `example/` — showcase diagram sources and exports.
- `img/` — project icons.
- `scripts/` — repository validation and packaging checks.
- `src/` — extension source, starting at [`src/index.ts`](src/index.ts).
- `tests/` — automated tests and shared fixtures.

## Rules

- Never hand-edit the [vendored shape index](assets/data/SHAPE-INDEX-NOTICE.md), the `.golden.sha256` baseline, installed dependencies, or generated output in `coverage/`. For intentional asset refreshes, follow the [contributor conventions](CONTRIBUTING.md#conventions); for example renders, see [re-exporting after edits](example/README.md#re-exporting-after-edits).
- Keep local environment values in `.env` or an ignored `.env.*` file. `.env.example` is not ignored: use placeholders there, never secrets. Keep automation credentials in the repository's secret store.
- For extension APIs, read the documentation and examples shipped with the installed dependency. For telemetry or privacy changes, consult the observability documentation for the version in use.
- Keep export changes on the staged-file path in [`src/drawio.ts`](src/drawio.ts): verify rendered output before publishing it to the destination.

## Documents

- [README](README.md) — installation, compatibility, and everyday use.
- [Contributing](CONTRIBUTING.md) — change conventions and the required validation gate.
- [Project model](.mission/project.yaml) — stack versions, area ownership, and check coverage.
- [Testing](docs/testing.md) — choose a check by the area it covers.
- [Extension reference](docs/reference.md) — command options, defaults, and output contracts.
- [Architecture overview](README.md#architecture) — see how authoring, validation, and rendering fit together.
- [Examples](example/README.md) — find editable samples and learn how to refresh their exports.
- [Security](SECURITY.md) — review runtime permissions or report a security issue privately.
- [Changelog](CHANGELOG.md) — check what changed between releases.
- [Code of Conduct](CODE_OF_CONDUCT.md) — read the project's expectations for participation.
