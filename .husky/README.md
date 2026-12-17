# Git Hooks (`.husky/`)

PropChain Backend uses **Husky v9** and **lint-staged** to catch formatting, linting, type-safety, and unit-test regressions locally before changes reach remote branches.

## Setup

Hooks are installed automatically during `npm install` via the `"prepare": "husky"` script in `package.json`. To re-initialize manually:

```bash
npm run prepare
```

## Hook Behavior

### 1. `pre-commit`

Runs automatically on `git commit`:

1. **TypeScript strictness check** (when `tsconfig*.json` is staged): runs `node scripts/check-tsconfig-strict.js` to ensure strict compiler flags cannot be weakened accidentally.
2. **Staged file checks (`lint-staged`)** configured in `package.json`:
   - `*.ts`: `eslint --fix --max-warnings=0` followed by `prettier --write`
   - `*.json`: `prettier --write`
   - `*.md`: `prettier --write`

### 2. `pre-push`

Runs automatically on `git push`:

1. **Strict tsconfig verification**: `node scripts/check-tsconfig-strict.js`
2. **Full TypeScript type-check**: `tsc --noEmit` (verifies compilation without mutating `dist/`)
3. **Unit test gate**: `npm test -- --bail` (excludes `/test/database/` per `jest.config.js` so a live database is not required)

## Environment Overrides & Backward Compatibility

| Variable                | Effect                                                                 |
| ----------------------- | ---------------------------------------------------------------------- |
| `HUSKY=0`               | Disables all Husky hooks (standard Husky v9 behavior, CI-friendly)     |
| `SKIP_GIT_HOOKS=1`      | Skips both `pre-commit` and `pre-push` hooks                           |
| `SKIP_PRE_COMMIT=1`     | Skips only the `pre-commit` hook                                       |
| `SKIP_PRE_PUSH=1`       | Skips only the `pre-push` hook                                         |
| `PRE_PUSH_SKIP_TESTS=1` | Runs `tsconfig` and `tsc --noEmit` on push while skipping unit tests   |

Git's native `--no-verify` flag (`git commit --no-verify` / `git push --no-verify`) also remains supported for emergency hotfixes.

## Troubleshooting

- **`lint-staged is not available` / `node_modules not found`**: Run `npm install` (or `make install`) so local binaries exist under `./node_modules/.bin`.
- **Lint or formatting failures on commit**: Run `make lint` (`npm run lint`) and `make format` (`npm run format`), stage the updated files, and re-run `git commit`.
- **Type-check failures on push**: Run `make typecheck` locally to inspect full compiler diagnostics.

## Security & Operational Impact

- **Supply-Chain & Offline Safety**: Both hooks resolve binaries directly from `./node_modules/.bin` (or `npx --no-install`), preventing implicit network downloads or arbitrary remote package execution during `git commit` / `git push`.
- **Non-Destructive Execution**: `pre-push` validates types with `tsc --noEmit` rather than `nest build`, leaving existing `dist/` build artifacts untouched.
- **Defense in Depth**: Client-side Git hooks improve developer feedback loops but can be bypassed via `--no-verify`; CI pipelines remain the authoritative enforcement boundary.
