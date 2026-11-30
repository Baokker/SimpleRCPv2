# S1 real-merge mining

Pilot scripts for mining semantic-conflict scenarios from real TypeScript merge
history. The full report is
`docs/conflict-guard/experiment/s1-real/PILOT.md`.

## Safety

- Third-party repositories are cloned into `.test-workspaces/s1-mining/repos/`,
  which is git-ignored. No third-party source is committed.
- Dependencies are installed with `--ignore-scripts`. Repositories with
  `preinstall`, `install`, or `postinstall` scripts are rejected by the
  preparation helper; the miner itself does not execute repository lifecycle
  scripts.
- Only `tsc` and the repository's declared unit-test script are executed.
- No model calls are made in this phase.

## Layout

```
scripts/s1-real/
  mine.ts        merge enumeration, scope filtering, four-version labels
  summarize.ts   aggregate JSONL results into summary.json / summary.md
  repos.json     repository list, license, test command overrides
```

Runtime state (not committed):

```
.test-workspaces/s1-mining/
  repos/         full clones
  scratch/       per-repository worktrees used for B/P1/P2/A
  results/       per-repository JSONL
  logs/          tsc/test/install logs
  summary.json   aggregate
  summary.md     aggregate, Markdown
```

## Usage

Run from the repository root:

```sh
# Scope analysis only (no install, no test execution)
node --experimental-strip-types scripts/s1-real/mine.ts \
  --repo gvergnaud/ts-pattern --scan 400 --dry-run

# Execute labels
node --experimental-strip-types scripts/s1-real/mine.ts \
  --repo gvergnaud/ts-pattern --scan 400 --max-allow 20 --max-block 10

# Block-first screening: run A once and stop if A passes
node --experimental-strip-types scripts/s1-real/mine.ts \
  --repo ReactiveX/rxjs --scan 400 --block-first --min-overlap 1 \
  --max-allow 0 --max-block 10

# Aggregate
node --experimental-strip-types scripts/s1-real/summarize.ts
```

Useful flags:

- `--scan N`: number of recent merge commits to inspect (default 80).
- `--only <sha-prefix>`: process one merge only, for debugging.
- `--dry-run`: scope analysis only.
- `--block-first`: run the auto-merge tree once before B/P1/P2; passing A
  scenarios are recorded as `screen-allow` and skipped.
- `--min-overlap N`: skip scenarios whose P1/P2 changed-file and symbol overlap
  score is below N.
- `--out <file>`: alternate JSONL output.
- `--max-allow`, `--max-block`: stop after enough labels of each kind.

## Label rule

For merge `M` with parents `P1`, `P2` and base `B = git merge-base P1 P2`:

1. Re-merge with `git merge-tree --write-tree P1 P2`; use the resulting tree
   `A`, not the committed merge.
2. Run `tsc --noEmit --skipLibCheck -p <config>` and the declared unit test
   three times on each of `B`, `P1`, `P2`, `A`.
3. Exclude inconsistent runs, a failing `B`, or a failing `P1`/`P2`.
4. `A` fails while the other three pass -> `should-block`; all pass ->
   `should-allow`.
5. `typecheck` vs `runtime-only` is recorded from whether `A`'s `tsc` failed.

## Scope rule

- Both sides must change at least one `.ts` file.
- Non-`.ts` files are recorded as ignored context (docs, lockfiles, CI, etc.).
- Total `.ts` added + deleted lines per side <= 300.
- Distinct changed symbols per side <= 10, using the smallest enclosing named
  TypeScript declaration for each changed line.
- Text-conflict merges and one-sided merges are skipped.

## Environment notes

- Each scenario installs dependencies at `B`, not at HEAD:
  `npm ci` for `package-lock.json`, `yarn --frozen-lockfile` for `yarn.lock`,
  `pnpm --frozen-lockfile` for `pnpm-lock.yaml`, otherwise
  `npm install --before <B date>`.
- Old `registry.npm.taobao.org` URLs in a scratch `yarn.lock` are rewritten to
  `registry.npmjs.org`; the repository's lockfile is not modified.
- `tsc` uses the repository's build/typecheck tsconfig when available, because
  the default `tsconfig.json` is often stricter than the build config.
- `immer` overrides the test command to `jest` only; the repository's `test`
  script also runs a build and Flow checks.

## Known limitations

- Merge enumeration changed during the pilot (`--first-parent` vs all merges);
  freeze one rule before building the final dataset.
- Test coverage limits the execution oracle: a clean auto-merge with green
  tests is labeled `should-allow` even if it is semantically inconsistent.
- Dependency reconstruction for old lockless repositories is approximate.
- Symbol counting is heuristic.
- The pilot includes repositories above the 20k-source-line limit for yield
  exploration; exclude them from the final dataset.
