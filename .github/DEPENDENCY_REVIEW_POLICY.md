# Dependency Update Review Policy

This policy defines how Dependabot, automated security updates, and manually
raised dependency updates are validated before they merge. It applies to
`package.json`, `package-lock.json`, and GitHub Actions versions.

## Scope and Sources of Updates

Dependency PRs come from these sources:

- **Dependabot security updates** for advisories in production or development
  dependencies.
- **Dependabot version updates** for routine patch, minor, and major releases.
- **Manual dependency PRs** raised by contributors.
- **Scheduled audit findings** from `.github/workflows/dependency-audit.yml`.

## Required Checks Before Merge

Every dependency PR must pass the existing CI checks and meet these rules:

1. **Automated checks**: the dependency audit workflow, lint, type check, unit
   tests, and build must pass. Do not merge with failing checks or skipped jobs.
2. **Production vulnerabilities**: `npm audit --omit=dev` must not report any
   `high` or `critical` vulnerability on the PR branch.
3. **Lockfile review**: confirm the lockfile change matches the manifest change
   and contains no unexpected package additions, removals, or registry changes.
4. **Release notes**: read the changelog or release notes for the target
   version. Confirm there are no breaking changes that affect current usage.
5. **Import and API usage**: search the codebase for direct use of the changed
   package. Confirm existing imports, types, and runtime calls stay compatible.
6. **Scripts and native modules**: new or changed `postinstall`/`install`
   scripts, native bindings, and binary downloads need explicit reviewer
   approval before merge.
7. **Licence and provenance**: confirm the new version keeps an approved
   licence and comes from the official registry or publisher.
8. **Transitive changes**: for major bumps or advisories, review the full
   dependency diff, not only the direct package.

## Review Rules by Update Type

| Update type | Reviewer requirement | Merge window |
| ----------- | -------------------- | ------------ |
| Patch release of a direct dependency | One maintainer review | After required checks pass |
| Minor release of a direct dependency | One maintainer review with release-note confirmation | After required checks pass |
| Major release of a direct dependency | One maintainer review plus an explicit rollback note | After required checks pass and a compatibility check |
| `critical` security advisory in a production dependency | One maintainer review | As soon as possible after checks pass |
| `high` security advisory in a production dependency | One maintainer review | Within the next working day after checks pass |
| `moderate` or `low` security advisory | One maintainer review | Normal review cycle |
| Dev-only dependency update | One maintainer review | Normal review cycle |
| GitHub Actions version bump | One maintainer review of the action source and pinned version | After workflow runs succeed |

## Handling Failing or Risky Updates

- If a security update fails checks, do not merge it. Open a follow-up issue,
  record the failing check, and either pin the last safe version or apply a
  targeted patch.
- If a major update cannot be validated quickly, close or hold the automated PR
  and create a tracked issue with the compatibility findings.
- Do not disable or weaken existing tests, audit thresholds, or workflow
  permissions to make a dependency PR pass.
- Do not edit generated lockfile entries by hand to force resolution.

## Security Advisory Process

1. Review the advisory severity, affected versions, and exploit conditions.
2. Confirm whether the vulnerable code path is reachable in this project.
3. Prefer the smallest upgrade that resolves the advisory.
4. If no fix exists, document compensating controls in the tracking issue.
5. For `critical` production advisories, treat the update as an emergency:
   notify maintainers, complete review as soon as possible, and monitor after
   deploy.

## Rollback

Each dependency PR must be revertible with a normal revert commit. Major and
security updates must record the previous version in the PR description so a
rollback pin is possible without investigating git history.

## Record Keeping

- Link the advisory ID or release notes in the PR description.
- Keep the dependency audit workflow enabled on `main` and `develop`.
- Review this policy when the audit workflow, package manager, or release
  process changes.
