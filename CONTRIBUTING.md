# Contributing to PropChain BackEnd

Thank you for helping improve PropChain! This guide covers the contribution workflow, local commands, and PR expectations.

## 1. Report an issue

Before opening a new issue:
1. Search existing issues to avoid duplicates.
2. Include a clear title, problem/goal, reproduction steps (for bugs), expected vs actual behavior, and relevant logs/env details.

## 2. Branch workflow

Create branches from `main`:

- `feature/<issue-or-short-description>`
- `fix/<issue-or-short-description>`
- `chore/<short-description>`
- `docs/<short-description>`

Example:

```bash
git checkout main
git pull origin main
git checkout -b fix/123-auth-refresh-validation
```

Use lowercase kebab-case branch names and keep one issue/focus per PR.

## 3. Local setup

```bash
npm install
cp .env.example .env
npm run db:generate
npm run migrate
npm run start:dev
```

For Docker-based local infra, see the Docker workflow in `README.md`.

## 4. Commands (lint, tests, migrations)

Run the relevant checks before opening a PR:

```bash
# Lint (CI expects zero warnings)
npm run lint -- --max-warnings=0

# Format
npm run format

# Unit tests
npm test

# E2E tests (when API/DB behavior changes)
npm run test:e2e

# Coverage (when useful for the change)
npm run test:cov
```

Database/Prisma commands:

```bash
# Generate Prisma client after schema changes
npm run db:generate

# Apply/create migrations locally
npm run migrate

# Reset local DB (destructive)
npm run migrate:reset

# Seed (scoped by SEED_ENV; see README)
npm run db:seed
```

## 5. Pull request expectations

A good PR should:
- be small and focused (one issue/feature)
- be based on up-to-date `main`
- include a clear title and summary
- link related issue(s) (e.g. `Closes #123`)
- list what changed and why
- include test/lint commands run locally (and results)
- note migrations/env/config impacts when applicable
- include screenshots or API examples for behavior/docs-visible changes when helpful

Suggested PR checklist:

- [ ] Branch is up to date with `main`
- [ ] `npm run lint -- --max-warnings=0` passes
- [ ] Relevant tests pass (`npm test` / `npm run test:e2e`)
- [ ] Migrations/docs updated when needed
- [ ] No secrets or `.env` values committed

## 6. Review and merge

- Address review feedback with follow-up commits on the same branch.
- Rebase/merge `main` if conflicts appear.
- Keep discussion in the PR/issue thread.

## 7. Pre-commit hooks

This repository uses **Husky** and **lint-staged**.

On `git commit`:
1. ESLint runs with `--fix` on staged `.ts` files
2. Prettier formats staged `.ts`, `.json`, and `.md` files

If a hook fails, fix the issue and retry the commit.

## 8. Code style

- Follow existing NestJS/module patterns.
- Keep changes typed and testable.
- Prefer small, reviewable diffs.
- Do not commit secrets or generated credentials.
