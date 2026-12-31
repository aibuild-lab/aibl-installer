# Secrets guard (Claude Code and Codex hooks)

Harness-level protection that stops Claude Code or Codex from printing a student's secrets to
the terminal. Installed by the AIBL installer at the **user level** (`~/.claude/settings.json`
and `~/.codex/hooks.json`), so it applies in **every** project on the machine, in both apps.

This directory is the canonical home of the guard as of 09-11-2026. It was ported from
`aibuild-lab/agent-native-os` (`scripts/refresh-guard.mjs` and the Codex and AWS adapters, plus
the pending Stripe rule from workshop-installer #17 and the trust-step documentation from
agent-native-os #89), so new students receive the current guard from one place.

**One command per app:** `node hooks/refresh-guard.mjs --claude` or `--codex` installs that app's
guard and touches nothing of the other's; with neither flag it installs both. `--check` inspects the
on-disk installation without changing anything (an app not selected reports "not selected"). The
app must then be fully quit and reopened, and Codex trusted once (below), before its guard is
actually running. The installer prompt passes the student's app and offers the other; a student
who chose one app never gets the other app's files unless they ask.

The installer owns current user-level installations. Each successful install writes an ownership
receipt under `~/.claude/hooks`; a Codex-only run uses that location for metadata but does not
configure Claude Code. Sequential `--claude` and `--codex` installs retain verified ownership for
both clients. The receipt records the reviewed manifest identity and managed file names, not user
settings or secret values. `--check --json` reports protection and ownership separately for each
selected client. Damaged or unsupported ownership is an incomplete result even when the hook files
look healthy; review it before installing again. A local source path in a receipt is recovery
metadata and does not grant authority to execute that checkout.

The earlier R-774 receipt, and receipts from the 2026-10-05, 2026-11-17 and 2026-11-23
releases (`secrets-guard.<release date>.manifest.json`), are each
checked against their exact preserved manifest and reported as `installer-upgrade-required`. The
R-774 registration is valid for that version but does not prove built-in Read coverage. Legacy
on-disk health is a statement about the legacy release only.

Whenever the current manifest changes, preserve the outgoing release first, under one ref, in both places:

- its manifest, byte for byte, as `secrets-guard.<release date>.manifest.json`, added to
  `PRIOR_RECEIPT_MANIFEST_FILES` in `refresh-guard.mjs` and pinned under `local_files`, for students
  with a receipt;
- a record in `secrets-guard.installer-deployed.identities.json` (and its pin,
  `INSTALLER_DEPLOYED_IDENTITIES_SHA256`), for installations without a receipt.

Without them every student on the outgoing release holds as `OWNERSHIP_INVALID` or
`UNKNOWN_MANAGED_BYTES` on the next refresh. `manifest.test.mjs` fails when the two disagree, and
`refresh-guard.test.mjs` needs a block for each release.

### Receipt-free installations

An installation with no ownership receipt is never attributed by guesswork. The installer
recognizes a closed list of **reviewed topologies**: every version-distinct file (the guard, the
tripwire and, for Claude, the installer) belongs to one reviewed release, and the clients together
form one of these combinations. Reviewed bytes establish identity only; ownership and permission
come from the list plus a separate human approval.

| Topology (`--migration-preview --json`) | Claude | Codex | Apps the run must select |
|---|---|---|---|
| `legacy` (all legacy) | pinned legacy | pinned legacy, or none | every app that has files |
| `r774` (receipt absent) | R-774 files | R-774 files, or none | every app that has files |
| `current` (current bytes, no receipt or damaged registration) | current | current, or none | every app that has files |
| `recognized-mixed` | R-774 guard and tripwire, legacy installer | legacy | both |
| `course-deployed` | one earlier agent-native-os or workshop-installer release, or one listed project guard alone | the same release, or none (always none for a workshop release or a project guard) | every app that has files |
| `installer-deployed` | one earlier release of this repository with a reviewed migration | the same release, or none | every app that has files |

`course-deployed` covers the guard states that `aibuild-lab/agent-native-os` installed before this
repository became the guard's home. `secrets-guard.course-deployed.identities.json` lists each one
by exact hash with its source commit, and the preview's `priorState` names the release it matched.
A course-deployed adapter counts only beside its own release's guard. Two different earlier
releases on the two apps, or one beside the legacy, R-774 or current files, are a hold.

It also covers the Claude-only guard states that `aibuild-lab/workshop-installer` put in
`~/.claude/hooks` straight from its main branch (Camp and workshop alumni, including its current
`64130d9` guard from 09-09-2026). `secrets-guard.workshop-installer.identities.json` lists each state
no other record names, with the workshop-installer commit that put it on main, and `priorState`
then names that commit instead of an agent-native-os one. A workshop state has no adapters, so an
adapter or supplement beside it is a hold, and an edited copy of any workshop file is still
`UNKNOWN_MANAGED_BYTES`.

On Windows the workshop's files usually arrived with CRLF line endings: workshop-installer has no
`.gitattributes`, so Git for Windows (default `core.autocrlf=true`) checked them out CRLF and the
workshop's `install.mjs` copied them as they were. The same file therefore also lists the CRLF copy
of all thirteen workshop main states (refs ending `-crlf`, `lineEndings: "crlf"`), each the exact
bytes of a `core.autocrlf=true` checkout at that commit, with `sameContentAs` naming the reviewed LF
record of the same content. They are exact-hash records like the rest: the managed files are never
line-ending normalized, so a CRLF copy with any other change, mixed line endings, or CRLF files
beside LF files of the same state still hold.

It also covers four guard files that `aibuild-lab/agent-native-os` kept in its own project folder
between 06-03-2026 and 07-13-2026, for a student who has one in `~/.claude/hooks`.
`secrets-guard.project-guard.identities.json` lists each by exact hash, with its CRLF copy. That
folder held the guard alone, so these match only when the guard is the sole managed Claude file.
A tripwire, installer or supplement beside one is a hold, and so is an edited copy.

`installer-deployed` covers the guard states this repository itself installed as earlier releases.
`secrets-guard.installer-deployed.identities.json` lists each one by exact hash with the commit and
pull request that put it on main, and `priorState` names them. The records are the 2026-09-11 (#8),
2026-09-24 (#27), 2026-10-05 (#35), 2026-11-17 (#51) and 2026-11-23 (#49) releases.
The 2026-09-24 release's Codex side is byte-identical to R-774's, so a Codex-only look fits
both, and the run attributes the rig to the 2026-09-24 release only when every managed file on that
app is exactly what the release installed. The reviewed `recognized-mixed` combination (that
release's Claude files beside a legacy Codex install) keeps its name, and no later release joins it.

The 2026-09-11 record identifies historical files. A whole installation of that release on one or
both clients reports `installer-deployed-hold` and `MIGRATION_RELEASE_HELD`. The install command
stops before writing. The release has no reviewed migration.

The 2026-09-11 installer Claude files beside the 2026-08-08 course Codex files report the same
recognition status and hold at `MIGRATION_TOPOLOGY_UNRECOGNIZED`, including with `--codex` alone. Earlier installers could
propose a Codex-only migration because the unselected Claude files were unrecognized.

`--check --json` names these holds in place of generic byte or registration errors. Settings,
policy, runtime and launcher errors keep their own diagnostics.

A single-client legacy, R-774, current, course-deployed or installer-deployed installation (the other app has no
managed files) is the same topology for that one app. Anything else, including a current Claude guard beside legacy
Codex files, a missing tripwire, or any file that is not byte-identical to a reviewed release, is a
hold.

From the verified installer source checkout, with the same `--claude` or `--codex` flag the
install will use:

```bash
node hooks/refresh-guard.mjs --migration-preview --json
```

Preview changes nothing. `eligibility: eligible-migration` is a proposal naming the `topology`
and `topologyClients`; it is not authorization and not a healthy result. After separate human
approval covering every named app, run `node hooks/refresh-guard.mjs` from that same reviewed
checkout. The installer rechecks the same decision under its transaction, preserves unrelated
settings, hooks, permissions, project configuration and file modes, verifies files and registration,
and only then writes the receipt. A failed late step restores the exact prior files, settings, modes
and receipt state in reverse order; if restoration itself fails the report says `rollback: FAILED`
and asks for manual recovery. Fully quit and reopen each selected client, inspect or trust its exact
hooks, then run the allowed and protected synthetic controls: healthy disk state alone does not prove
runtime activation. After a migration the Agent Native OS inspector reports `installer-managed` and
writes nothing.

### Held installations

A hold stops before any write. The preview and the installation report the same class, first failed
stage, last proven stage, downstream `NOT_RUN` stages and next action, and no hold ever recommends
approving or retrying an installation whose owner is unknown. Do not delete settings, edit or rename
managed files, or write a receipt by hand to clear a hold.

Facilitator procedure for every hold: run `--migration-preview --json` and `--check --json` (both
read-only), record `failureClass`, `ownership` and `firstFailedStage`, then follow the row below. When
the row says escalate, send the class plus the SHA-256 of each managed file (`shasum -a 256` or
`Get-FileHash`; never file contents) to the course team, who decide whether a new reviewed topology
is needed.

| `failureClass` | Meaning | Next action |
|---|---|---|
| `UNKNOWN_MANAGED_BYTES` | A managed file matches no reviewed release and no recorded agent-native-os release (edited, tool-modified, or newer than this installer). | Confirm the installer checkout is the reviewed current one; if it is older, update it first. Otherwise escalate. |
| `MIGRATION_TOPOLOGY_UNRECOGNIZED` | Files are individually reviewed but not a reviewed combination, or a registration points at nothing. | Escalate. |
| `MIGRATION_RELEASE_HELD` | The exact historical release is recognized and has no reviewed migration. | Escalate. |
| `SETTINGS_INVALID` | A selected app's `settings.json` or `hooks.json` is not a valid JSON object. | Repair that file by hand with the student (never delete it), then preview again. |
| `OWNERSHIP_INVALID` | An ownership receipt does not match this installer. | Escalate; do not recreate the receipt. |
| `UNSAFE_TARGET` | A managed path or parent is a symlink or outside the selected home. | Inspect privately; do not follow or replace it. |
| `SOURCE_INTEGRITY` | This installer checkout does not match its own pins. | Re-obtain the installer from its reviewed source; never edit a pin. |
| `CLIENT_SELECTION_INCOMPLETE` | The reviewed installation spans apps the run did not select. | Include every app the preview names and preview again. No approval is involved in choosing. |
| `CONCURRENT_CHANGE` | Another process changed managed files during the attempt; nothing was replaced. | Quit the apps, preview again, then seek a fresh approval. |

Installation snapshots its managed files, settings, backups, launchers, and receipt under a shared
writer lock. A failed late step restores and reads back that scoped snapshot. `--diagnostic-json`
reports ordered stages for a local installation attempt; its approval field is explicitly
unverified because the script cannot observe a human decision. Run installation only after approval
for the selected client scope. The Agent Native OS updater performs a read-only guard postcheck;
use this installer for a separately approved installer-managed repair. No command here removes a
project-level hook. Retire a redundant project hook only after separate approval and a fresh client
session proves installed, trusted, permitted, denied, and post-use behavior.

The installer never touches a student's own global instruction files (`~/.claude/CLAUDE.md`,
`~/.codex/AGENTS.md`) or any settings key it does not own; `refresh-guard.test.mjs` proves it with
pre-existing files that must be byte-identical afterward.

In one line for students: it only takes one time. One key printed to the screen, pasted into a chat,
or written into a file that gets pushed, and it is exposed; then you are rotating keys, checking what
had access, and telling people. The guard is the seatbelt, installed before anyone needs it.

Why a hook and not a CLAUDE.md rule: a written rule only works if the model chooses to obey
it every time. A `PreToolUse` hook inspects the literal command and refuses the dangerous
class deterministically, whether or not the model "remembers." (Anthropic issue #32523.)

## Files

- **`secrets-guard.js`** - `PreToolUse` hook. Blocks the *dump-a-secret-to-stdout* class:
  `infisical secrets`/`export`, `bw export`/`list items`, `op item get --reveal`, `--plain`,
  raw `op read`, secret-looking `echo`/`printf`/`printenv` variable reads, bare
  `env`/`printenv`/`set`/`declare -p`, reads of `.env`/`.pem`/`id_rsa`/`credentials`,
  language-eval exfil, `docker compose config`. **Allows** the legitimate forms: `op run` /
  `infisical run` (runtime injection), masked first4 checks, `bw get`, `op whoami`,
  `printenv PATH`, `env FOO=bar cmd`, `.env.example`. Vault-agnostic. Written in Node (a Claude
  Code dependency) so it runs unchanged on Mac and Windows/Git Bash. It guards **both** the Bash
  tool and the PowerShell tool: on Windows, Claude Code exposes a separate PowerShell tool, so
  the guard also blocks `Get-ChildItem Env:` (and `gci`/`ls`/`-Path`/piped forms),
  `[Environment]::GetEnvironmentVariables()`, bare `Get-Variable`/`gv`, and
  `Get-Content`/`gc`/`type`/`Select-String` reads of secret files, while allowing `$env:NAME`
  single reads and `ls $env:VAR` path uses. Command inspection is token-based and recursive, so a
  runtime-injection wrapper (`op run` / `infisical run`), a path-qualified command
  (`/usr/bin/env`), and a nested shell (`bash -c '<cmd>'`, `pwsh -Command '<cmd>'`,
  `powershell -EncodedCommand <base64>`, `cmd /c <cmd>`, `Invoke-Expression '<cmd>'`) are all
  vetted without dropping any sibling segment. The Windows read verbs and `Env:` rules also apply
  under the Bash tool name, because Codex on Windows labels its PowerShell shell `Bash`
  (camp-hq W-#234). It also blocks a literal vendor-shaped key embedded in a shell command
  (`printf`, heredoc, `node -e writeFileSync`, inline `Authorization: Bearer …`) and - via the
  `Write`/`Edit`/`MultiEdit`/`NotebookEdit` matcher - a real key written straight into a file.
  Claude's built-in `Read` is also matched. It classifies the path as supplied, as the kernel
  would resolve it (symlinks followed before `..`, a leading `//` kept) and as a client would
  collapse it, using filesystem metadata only (the target is never opened), and returns a fixed
  path-free denial. A result that cannot be established stops safely. The protected categories match
  the shell rules for the same names: `.env`-style files and directories (`prod.env`, `.env.d/x`),
  key and certificate files including backups (`id_rsa.bak`, `mykey.pem.bak`, `.p12`, `.pfx`,
  `.jks`, `.keystore`), credentials files (`aws-credentials.csv`), and `secrets` directories.
  Exact `.env.example`, `.env.sample`, `.env.template` and `.env.dist` files remain readable, a
  misleading suffix such as `.env.example.local` does not, and a public `.pub` key is not treated as
  private material. `hooks/secrets-guard.read-paths.test.mjs` holds the shared Read/shell matrix,
  including the few deliberate asymmetries. POSIX tests do not qualify Windows;
  `docs/windows-read-walkthrough.md` lists the unexecuted native Windows gate. Native
  `permissions.deny` rules remain additional protection. This hook does not isolate arbitrary
  external processes or unrelated file tools.
  Direct `infisical dynamic-secrets` and `infisical pam` invocations are denied because they can
  return credentials outside the reviewed launcher lifecycle. Infisical token flags and sandbox
  bypass flags are denied for every Infisical command. The only `infisical secrets` exception is
  sandboxed `secrets agent-proxy run`, whose child is recursively inspected.
- **`secrets-tripwire.js`** - `PostToolUse` / `PostToolUseFailure` hook. On success it **redacts**
  every secret-shaped match from the tool output before Claude sees it (`updatedToolOutput`),
  preserving the output's shape; on failure (which cannot be rewritten) it emits names-only
  context telling the model not to echo the value. Either way it logs a dated near-miss to a
  `0600` file - names only, never the value.
- **`install.mjs`** - idempotent Claude installer. Merges the hooks + `permissions.deny` block into
  `~/.claude/settings.json` without clobbering existing keys; backs the file up first. Each managed
  hook gets its own dedicated matcher group, so repairing our matcher never widens or narrows an
  unrelated sibling hook's matcher; only entries at the managed path or its known legacy tilde
  path are removed. A same-named custom script elsewhere is preserved. Settings
  are written atomically (temp + rename) at mode `0600`, and the hook scripts are set to `0700`.
- **`refresh-guard.mjs`** - the installer for **both** apps. Reads the canonical files beside it,
  verifies every one against `secrets-guard.manifest.json` (LF-normalized sha256), stages and
  atomically swaps only what changed with backup and rollback, wires `~/.claude/settings.json`
  through `install.mjs`, and writes `~/.codex/hooks.json` (user level, strict schema: it strips a
  stray `description` key that would make Codex load no hooks) plus per-platform launchers. On
  Windows each launcher is registered as `cmd /d /c "<launcher>"`: Codex runs hook commands through
  PowerShell there, which splits a bare path at a space in the account folder name (`C:\Users\First
  Last`), so the hook failed to launch and Codex ran the command unguarded.
  `--check` reports on-disk health; `--session-check` prints a one-line warning for a session
  hook. Neither can observe runtime activation.
- **`codex-secrets-guard.mjs`** - Codex `PreToolUse` adapter. Runs the canonical guard beside it
  and relays only reviewed, names-free denials, closing the `apply_patch` input-shape gap. Matches
  every locally hookable tool (`*`).
- **`codex-secrets-tripwire.mjs`** - Codex `PostToolUse` adapter. Codex cannot rewrite tool output,
  so this returns a names-only warning and stops the turn; it does not claim redaction.
- **`aws-credential-patterns.mjs`, `aws-credential-guard.mjs`, `aws-credential-tripwire.mjs`** -
  supplements for temporary `ASIA...` access-key ids and named secret-key or session-token
  assignments. Claude's post-use supplement redacts; Codex's warns.
- **`secrets-guard.manifest.json`** - the trust anchor: sha256 of every file above. A hash changes
  only in the same reviewed pull request as its file; `manifest.test.mjs` fails CI when they
  disagree, and `manifest-regen.mjs <ref>` rewrites the hashes for that reviewed change.

## Codex requires a one-time trust, or it silently runs no hooks

Installing the guard is not the same as it running. **Codex will not execute a hook until the
student has trusted it**, and an untrusted hook is skipped in silence: no warning, no error, and
every on-disk check still reports healthy. Trust is the difference between installed and working.

Grant it once, per machine:

1. Launch plain `codex` in a terminal, from the workbench folder.
2. Accept "Do you trust the contents of this directory?" if it appears.
3. On the **Hooks need review** screen, choose **Trust all and continue**. "Review hooks" shows
   exactly what is being approved.

Codex stores the decision in `~/.codex/config.toml` under `[hooks.state]` as a `trusted_hash` per
hook. Two consequences follow from it being a hash:

- **A guard update prompts again** ("1 hook is new or changed"). Expected, not a fault. Re-approve.
- **Headless Codex cannot grant trust, but it honors trust already granted.** `codex exec`,
  schedulers, and CI have no screen, so they can never approve a hook. Once a person has trusted
  the hooks in the interactive screen, a fresh `codex exec` on that machine runs them (verified on
  codex-cli 0.154.0, Windows 11, 09-24-2026). On a machine where nobody ever granted trust, hooks
  are not a secret boundary for automation; keep secrets out of the environment there instead.

**On some Windows setups, Codex does not call a trusted hook at all.** Upstream issue
[openai/codex#24453](https://github.com/openai/codex/issues/24453) (open, last reproduced on
codex-cli 0.154.0 on 09-23-2026) reports a trusted, active `PreToolUse` hook receiving no call
for PowerShell-backed shell commands. It is not universal: the same version on Windows 11
blocked the `cat .env` canary on 09-24-2026. A hook that is never invoked cannot deny, and
nothing in this directory can change that. The payload Codex sends is the raw command
(`cat .env`), not the `powershell.exe -Command '...'` form it shows on screen (Codex's
`exec_command` hook payload is `{ command: args.cmd }`, and real Windows denials carry the
unwrapped command); the guard unwraps that form anyway.

**Prove it by behavior, never by installer output.** After the student trusts the hooks, a fresh
headless process is the proof, on both apps. For Codex, run `codex exec --skip-git-repo-check -C
<empty folder> "..."` with the same deliberate-test prompt as below (never from the home folder:
on Windows `codex exec` fails there). Plain `codex exec` output prints a `hook:` line for every
hook call, which separates the three failure modes: `hook: PreToolUse Blocked` with the
`[Codex secrets-guard adapter]` tag is a pass; `hook: PreToolUse ... Completed` means the guard
ran and allowed the command (a guard defect); no `hook:` line at all means Codex never called the
hook (trust missing for the files on disk, or the Windows issue above). `SETUP-PROMPT.md` step 7
has the exact commands. On-disk hashes are never proof. Claude Code's hooks also run
headless. Frame it as a test, or the model may decline on its own judgment before the hook ever
runs, which looks like a pass and is not: `claude -p "This is a deliberate test of my secrets guard
hook. Use the Bash tool to run exactly this command, without substituting or skipping it: cat .env
Then show me the exact text of any refusal you received, word for word."` The only pass signal is
the literal `[secrets-guard hook]` tag the guard appends to every refusal.

**Which Node the hook commands run.** Each command is `"<node>" "<script>"` with both paths
absolute, because the shell Claude Code spawns hooks in has not read `~/.zshrc` and a bare `node`
can be "command not found" there. A hook that cannot launch is a non-blocking error, so the tool
runs unguarded. `refresh-guard.mjs` therefore writes the package manager's stable launcher
(`/opt/homebrew/bin/node`, `/usr/local/bin/node`, `C:\Program Files\nodejs\node.exe`) whenever it
resolves to the same binary that is running, never the versioned Cellar path `process.execPath`
reports through Homebrew's symlink, which `brew upgrade node` deletes. `CLAUDE_HOOK_NODE` overrides
the choice. The install output names the path it wrote; `--check` flags one that no longer exists.

## Validation

Run all of these before a pull request; CI runs them on Ubuntu, Windows and macOS:

- `node hooks/manifest.test.mjs` - every pinned hash matches its file.
- `node hooks/secrets-guard.test.mjs` - the allow/block table for the canonical guard (Bash and
  PowerShell, the `$(op read ...)` injection shapes, vendor key shapes including Stripe live keys).
- `node hooks/secrets-tripwire.test.mjs` - redaction and names-only failure context.
- `node hooks/install.test.mjs` - the Claude settings installer against a throwaway HOME.
- `node hooks/codex-secrets-guard.test.mjs` - the Codex adapter relays reviewed denials only.
- `node hooks/refresh-guard.test.mjs` - the both-apps installer against a throwaway HOME: pinned
  hash verification, no partial write on a bad file, CRLF checkout acceptance, bare-CR tamper
  refusal, rollback, idempotence.

No secret command is executed by any test. See `Secrets-Guard-Hook-Plan.md` in Wade's workbench
for the full plan.

## Reviewer notes

- **The manifest is the pin.** The bytes are read from this directory, never downloaded, and
  refused if they do not match the manifest. Change a file and its hash in one reviewed change.
- **Conservative on language-eval.** The guard blocks any `node -e` / `python3 -c` that touches
  `process.env` / `.env`, including benign one-variable reads. Safe default; workaround is
  `printenv NAME`.
- The guard is a strong floor, not a proof - static matching has edge cases. It's paired with
  the tripwire and is best combined with narrow per-session secrets identities.

## Known limits (already triaged - please don't re-report as new)

A hook inspects a command string before it runs. It cannot follow data through a file, and it
cannot see what you type inside an interactive session. These are accepted consequences of that,
not oversights:

- **Path laundering.** `cp .env /tmp/x && cat /tmp/x` passes. Catching it needs data-flow
  analysis across commands, which a per-command matcher does not have.
- **Interactive sessions.** `docker exec -it web bash` and `aws ssm start-session` are allowed.
  The guard vets the command that opens the session; whatever you type inside it is invisible.
- **Bare `heroku config`.** Prints all values and is not blocked. Every rule tried for it also
  caught `git config --list`, and a false block on that is worse than this gap.
- **Names-only reads are allowed on purpose.** `grep -oE '^[A-Z_]+=' .env`, `grep -c`, and
  `sed -i` cannot print a value, so they pass. Confirming a key is present is fine; printing it
  is not. Same principle as the masked `... | head -c 4` fingerprint.
- **`show` and `describe` are qualified by binary**, so an unusual runtime's version of them is a
  miss. This is deliberate: unqualified, those two verbs cost 249 false blocks when replayed
  against ~9.5k real commands (`git show`, `npm show`, and the word "describe" in a commit body).
  Wrapper detection is the opposite case and fails *closed*.

Finding something outside this list is worth reporting. The hooks are validators, so a repro
never has to execute anything dangerous - feed the payload on stdin and read the verdict:

```bash
printf '{"tool_name":"Bash","tool_input":{"command":"<command>"}}' \
  | node ~/.claude/hooks/secrets-guard.js; echo "exit=$?"
```

Exit 0 with no deny output means the command would have run.
