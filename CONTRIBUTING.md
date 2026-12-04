# Contributing to summon

Thanks for your interest in contributing! Whether it's a bug fix, a new layout preset, or better documentation, all contributions are welcome.

## Ways to Contribute

- Report bugs or suggest features via [GitHub Issues](https://github.com/juan294/summon/issues)
- Fix bugs or implement features via pull requests
- Improve documentation
- Share your Ghostty workspace configurations

### Contributions We'd Love

- Layout presets for specific workflows
- Better error messages and edge case handling
- AppleScript improvements for Ghostty integration
- Documentation and examples

## Toolchain & Versions

Summon targets specific toolchain versions. Using older versions may produce type
errors, build failures, or subtly wrong test results.

| Tool | Required version | Notes |
|------|-----------------|-------|
| Node.js | `24` (`.nvmrc`) to develop; `>=22.12` to run | tsup 9 declares Node `^22.18`, `^24.11` or `>=26` and ESLint 10 declares `^22.13`, so use the `.nvmrc` line for development. The published package needs only `>=22.12` |
| pnpm | `10.29.2` | Pinned via `packageManager` in package.json |
| TypeScript | `^6.0` | Strict mode + `noUncheckedIndexedAccess` |
| Vitest | `^4.x` | Dev dep; do not downgrade to v3 |
| tsup / esbuild | `^9.x` | Build tool; see `tsup.config.ts` |

### Checking your versions

```bash
node --version      # 24 (.nvmrc); the dev tools declare ^22.18, ^24.11 or >= 26
pnpm --version      # must be 10.29.2
```

### Staying current with Node

Use a version manager (nvm, fnm, or Volta). The committed `.nvmrc` holds the
development and CI line, the bare major `24`; `nvm use` in the clone root selects
it. The published support floor stays `>=22.12` (`engines.node`), and CI proves it
with a Node 22 test leg and a Node 22.12.0 smoke test of the published tarball.
The development tools declare a newer Node range than the published floor, so build on the
`.nvmrc` line and run only the built CLI on 22.12 to check the floor locally:

```bash
# with nvm (install first: nvm install also switches the shell to 22.12):
nvm install 22.12
nvm use && pnpm build
nvm exec 22.12 ./dist/index.js --version
```

### pnpm

Install or update pnpm globally:

```bash
npm install -g pnpm@10.29.2
# or via corepack:
corepack enable
corepack prepare pnpm@10.29.2 --activate
```

The `packageManager` field in `package.json` causes corepack to enforce this version
automatically if corepack is active.

## Development Setup

1. Fork and clone the repository:

   ```bash
   git clone https://github.com/<your-username>/summon.git
   cd summon
   ```

2. Install dependencies:

   ```bash
   pnpm install
   ```

3. Run tests to verify everything works:

   ```bash
   pnpm test
   ```

## Development Workflow

1. Create a feature branch from `develop`:

   ```bash
   git checkout develop
   git pull origin develop
   git checkout -b feat/your-feature
   ```

2. Make your changes and write tests.

3. Ensure all checks pass:

   ```bash
   pnpm test          # unit tests
   pnpm run typecheck # type checking
   pnpm run lint      # linting
   pnpm run build     # production build
   ```

4. Open a pull request targeting the `develop` branch.

### Testing Against Real Ghostty

Manual testing requires macOS with [Ghostty](https://ghostty.org) 1.3.1+ installed:

```bash
pnpm run build
chmod +x dist/index.js
./dist/index.js .                    # launch default workspace
./dist/index.js . --layout minimal   # test minimal preset
```

### Testing Against Real Rex

The Rex end-to-end suites need Rex (beta) with a connected app and an open window. Run them one file at a time; they create and remove their own sessions:

```bash
pnpm run build
SUMMON_REX_E2E_REQUIRED=1 pnpm exec vitest run src/e2e/rex-native.test.ts
SUMMON_REX_E2E_REQUIRED=1 pnpm exec vitest run src/e2e/rex-lifecycle.test.ts
SUMMON_REX_E2E_REQUIRED=1 pnpm exec vitest run src/e2e/rex-cli.test.ts
```

See [docs/rex.md](docs/rex.md#end-to-end-tests) and [docs/release/rex-e2e-guide.md](docs/release/rex-e2e-guide.md) for prerequisites and the manual steps.

## Commit Format

Use lowercase [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: add proxy support
fix: handle expired tokens gracefully
docs: update contributing guide
chore: bump dependencies
test: add coverage for auth module
refactor: simplify AppleScript generation
```

## Pull Request Guidelines

- Target the `develop` branch (not `main`)
- Keep PRs focused — one feature or fix per PR
- Include tests for new functionality
- Update documentation if behavior changes
- Ensure CI passes before requesting review

## Code of Conduct

This project follows the [Contributor Covenant Code of Conduct](CODE_OF_CONDUCT.md). By participating, you are expected to uphold this code.

## Security

If you discover a security vulnerability, please follow the [Security Policy](SECURITY.md) instead of opening a public issue.
