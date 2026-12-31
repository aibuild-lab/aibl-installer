# Reviewed historical hook bytes

These files are exact historical bytes of the guard components, kept so migration tests exercise
real reviewed content instead of comment-shaped stand-ins. They are test inputs only: they are
never executed, never installed by the installer, and never an authority.

Identity comes from the pinned compatibility records, not from this folder:

- `legacy/` is checked at test time against `hooks/secrets-guard.legacy.identities.json`
  (`secrets-guard-2026-09-08`).
- `r774/` is checked against the immutable `hooks/secrets-guard.r774.manifest.json`
  (`aibl-installer-r774-guard-ownership`). The R-774 tripwire is byte-identical to the current
  `hooks/secrets-tripwire.js` and is not duplicated here.
- `anos-2026-08-08/` holds the exact adapter from
  `aibuild-lab/agent-native-os@0d7a00dc:scripts/codex-secrets-guard.mjs`. The mixed-release test
  derives the LF guard from `workshop-f3cf6e2-crlf/` and checks the guard, tripwire and adapter
  hashes against `secrets-guard-2026-08-08` in the pinned course-deployed registry.
- `anos-2026-09-02/` is checked against the agent-native-os #108 record (`f3231373`) in
  `hooks/secrets-guard.course-deployed.identities.json` (`secrets-guard-2026-09-02`). Its tripwire
  and installer are the legacy bytes above, and its other adapters equal the current ones.
- `installer-2026-09-11/` holds the exact guard blob from `3e745a8` (#8), checked against
  `hooks/secrets-guard.installer-deployed.identities.json`. Its tripwire and installer match the
  legacy fixtures, and its adapters and supplements match the current files.
- `installer-2026-09-24/` is checked against `hooks/secrets-guard.installer-deployed.identities.json`
  (`aibl-installer-2026-09-24-secrets-guard-narrow-false-positives`, commit `181fa82`, #27). Its
  tripwire and adapters are the current bytes and are not duplicated here.
- `installer-2026-10-05/` (#35), `installer-2026-11-17/` (#51) and `installer-2026-11-23/` (#49) hold those releases' guards, checked
  against their preserved manifests. Their other files are the current bytes.
- `workshop-<commit>/` (six folders) are the exact `hooks/` blobs of `aibuild-lab/workshop-installer`
  at that commit, checked against `hooks/secrets-guard.workshop-installer.identities.json`. Each
  holds all three files, so a test can install a workshop state with its own `install.mjs`.
- `workshop-<commit>-crlf/` (thirteen folders, one per workshop main state) are the same three files
  as a Git for Windows checkout (`core.autocrlf=true`) of `aibuild-lab/workshop-installer` at that
  commit leaves them: CRLF line endings, nothing else different. Checked against the `-crlf` records
  in the same identities file. `.gitattributes` keeps them byte-exact (`-text`).
- `anos-project-<commit>/` (four folders) are the exact `.claude/hooks/secrets-guard.js` blobs of
  `aibuild-lab/agent-native-os` at that commit, checked against
  `hooks/secrets-guard.project-guard.identities.json`. The test derives each CRLF copy.

The `.bytes` suffix keeps editors, linters and hook-source scanners from treating them as live code.
