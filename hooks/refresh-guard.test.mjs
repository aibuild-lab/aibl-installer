#!/usr/bin/env node
// Hermetic test for hooks/refresh-guard.mjs (PR #62 review, 8Dvibes). Runs the REAL updater
// against a throwaway HOME + a throwaway repo (copied script + temp manifest) + a local source
// dir (GUARD_SOURCE_DIR). No network. Proves: pinned-hash verification, no partial write on a
// hash mismatch, settings ALWAYS repaired even when nothing changed, user-global health checks,
// session-safe diagnostics, and fail-safe behavior when the release is unpinned.
// Run: `node hooks/refresh-guard.test.mjs`.

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REAL_SCRIPT = fileURLToPath(import.meta.url).replace(/\.test\.mjs$/, ".mjs");
const REAL_LOCAL_FILES = [
  "aws-credential-patterns.mjs", "aws-credential-guard.mjs", "aws-credential-tripwire.mjs",
  "codex-secrets-guard.mjs", "codex-secrets-tripwire.mjs",
]
  .map((name) => [name, path.join(path.dirname(REAL_SCRIPT), name)]);
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
// The trust manifest pins LF-normalized content, so manifest regeneration must normalize the
// same way the guard does (pure CRLF -> LF, nothing else); a CRLF checkout must not change the
// pinned hashes, and a bare trailing CR must still change them.
const normalizeLf = (buf) => Buffer.from(buf.toString("utf8").replaceAll("\r\n", "\n"), "utf8");
function flipFirstByte(bytes) {
  const edited = Buffer.from(bytes);
  edited[0] ^= 1;
  return edited;
}

const failures = [];
const check = (name, cond) => {
  if (cond) console.log(`ok   - ${name}`);
  else { failures.push(name); console.error(`FAIL - ${name}`); }
};

// --- Portable snapshot IDs and the concurrent-change assessment ----------------------------------
// A controlled file is identified by its path relative to the disposable home, always spelled with
// "/" so an ID means the same thing on POSIX and on Windows (where path.relative uses "\"). The
// same helper builds the before and the after snapshot. Nothing below prints a file body, a
// snapshot value, a private path, child stderr or an unconstrained exception: a failure names only
// fixed predicates, closed identifiers and synthetic fixture IDs.
const portableId = (pathApi, base, target) => pathApi.relative(base, target).split(pathApi.sep).join("/");
const snapshotTree = (base) => {
  const entries = [];
  const walk = (directory) => {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, item.name);
      if (item.isDirectory()) walk(target);
      else entries.push([portableId(path, base, target), fs.statSync(target).mode & 0o777,
        fs.readFileSync(target).toString("base64")]);
    }
  };
  walk(base);
  return entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
};
const changedIds = (before, after) => {
  const index = (entries) => new Map(entries.map(([id, mode, body]) => [id, `${mode}:${body}`]));
  const was = index(before);
  const now = index(after);
  return [...new Set([...was.keys(), ...now.keys()])].filter((id) => was.get(id) !== now.get(id)).sort();
};
const bodyOf = (entries, id) => {
  const found = entries.find(([entryId]) => entryId === id);
  return found ? Buffer.from(found[2], "base64") : null;
};
const STAGE_ORDER = ["INPUT_SCOPE", "OWNER_DISCOVERY", "OWNER_BINDING", "INSTALLED_INSPECTION", "APPROVAL",
  "SOURCE_VERIFY", "STAGE_WRITES", "COMMIT_FILES", "REGISTER_HOOKS", "POST_VERIFY", "RECEIPT_COMMIT", "FINAL_REPORT"];
const CLOSED_NAME = /^[A-Z][A-Z_]{0,39}$/;
const closedName = (value) => (typeof value === "string" && CLOSED_NAME.test(value) ? value : "UNEXPECTED");
const SETTINGS_ID = ".claude/settings.json";
// The seam in refresh-guard.mjs appends exactly one LF to the settings file once ownership has been
// inspected. That is the only change the concurrent-change scenario is allowed to leave behind.
const assessConcurrentChange = ({ run, before, after, mutatedId = SETTINGS_ID }) => {
  let report = null;
  try { report = JSON.parse(run.stdout); } catch { report = null; }
  if (report === null || typeof report !== "object") report = null;
  const changed = changedIds(before, after);
  const was = bodyOf(before, mutatedId);
  const now = bodyOf(after, mutatedId);
  const stages = Array.isArray(report?.stages) ? report.stages : [];
  const failedAt = STAGE_ORDER.indexOf(report?.firstFailedStage);
  return {
    childCompleted: run.error === undefined && run.signal === null && Number.isInteger(run.status),
    exitClass: !Number.isInteger(run.status) ? "NONE" : run.status === 0 ? "ZERO" : "NONZERO",
    reportParsed: report !== null,
    failureClass: closedName(report?.failureClass),
    firstFailedStage: closedName(report?.firstFailedStage),
    lastGoodStage: closedName(report?.lastGoodStage),
    writesAttempted: report?.writesAttempted === true ? true : report?.writesAttempted === false ? false : "UNEXPECTED",
    writesCommitted: report?.writesCommitted === true ? true : report?.writesCommitted === false ? false : "UNEXPECTED",
    downstreamNotRun: failedAt >= 0 && STAGE_ORDER.slice(failedAt + 1).every((id) => stages.find((s) => s.id === id)?.status === "NOT_RUN"),
    mutationObserved: was !== null && now !== null && now.equals(Buffer.concat([was, Buffer.from("\n")])),
    unexpectedChangedIds: changed.filter((id) => id !== mutatedId),
  };
};
const concurrentPredicates = (a) => ({
  "child ran to completion and exited nonzero": a.childCompleted && a.exitClass === "NONZERO",
  "report names CONCURRENT_CHANGE first failing at STAGE_WRITES after SOURCE_VERIFY":
    a.reportParsed && a.failureClass === "CONCURRENT_CHANGE" && a.firstFailedStage === "STAGE_WRITES" && a.lastGoodStage === "SOURCE_VERIFY",
  "no write attempted or committed and every downstream stage NOT_RUN":
    a.writesAttempted === false && a.writesCommitted === false && a.downstreamNotRun,
  "the intentional settings mutation was observed (the test seam activated)": a.mutationObserved,
  "no other controlled file, setting, mode or receipt changed": a.unexpectedChangedIds.length === 0,
});
const concurrentDiagnostic = (a) => [
  `child=${a.childCompleted ? "completed" : "not-completed"}`, `exit=${a.exitClass}`, `reportParsed=${a.reportParsed}`,
  `failureClass=${a.failureClass}`, `firstFailedStage=${a.firstFailedStage}`, `lastGoodStage=${a.lastGoodStage}`,
  `writesAttempted=${a.writesAttempted}`, `writesCommitted=${a.writesCommitted}`, `downstreamNotRun=${a.downstreamNotRun}`,
  `mutationObserved=${a.mutationObserved}`, `unexpectedChangedIds=${JSON.stringify(a.unexpectedChangedIds.slice(0, 8))}`,
].join(" ");

// --- scratch layout ---
const root = fs.mkdtempSync(path.join(os.tmpdir(), "refresh-guard-"));
const home = path.join(root, "home");
const src = path.join(root, "src");
const repo = path.join(root, "repo");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(src, { recursive: true });
fs.mkdirSync(path.join(repo, "hooks"), { recursive: true });

const REQUIRED_DENY = [
  "Read(.env)", "Read(**/.env)", "Read(**/.env.local)", "Read(**/.env.*.local)",
  "Read(**/*.pem)", "Read(**/id_rsa)", "Read(**/id_ed25519)", "Read(**/credentials*)",
  "Read(**/.env.*)", "Read(**/secrets/**)",
];

// The updater runs the installer it just placed. This deterministic stub records each run and
// writes the same canonical user-level hook shape as the reviewed installer.
const STUB = {
  "secrets-guard.js": "#!/usr/bin/env node\nprocess.exit(0);\n",
  "secrets-tripwire.js": "#!/usr/bin/env node\nprocess.exit(0);\n",
  "install.mjs":
    "import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';\n" +
    "const m = path.join(os.homedir(), '.claude', 'installer-runs.txt');\n" +
    "fs.mkdirSync(path.dirname(m), { recursive: true });\n" +
    "fs.appendFileSync(m, 'ran\\n');\n" +
    "const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');\n" +
    "let settings = {};\n" +
    "if (fs.existsSync(settingsPath)) { try { settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')); } catch { process.exit(1); } }\n" +
    `settings.permissions = { ...(settings.permissions ?? {}), deny: ${JSON.stringify(REQUIRED_DENY)} };\n` +
    "const node = (process.env.CLAUDE_HOOK_NODE || process.execPath).split(path.sep).join('/');\n" +
    "const hook = (name) => path.join(os.homedir(), '.claude', 'hooks', name).split(path.sep).join('/');\n" +
    "settings.hooks = { ...(settings.hooks ?? {}),\n" +
    "  PreToolUse: [{ matcher: 'Bash|PowerShell|Read|Write|Edit|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: `\\\"${node}\\\" \\\"${hook('secrets-guard.js')}\\\"` }] }],\n" +
    "  PostToolUse: [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: `\\\"${node}\\\" \\\"${hook('secrets-tripwire.js')}\\\"` }] }],\n" +
    "  PostToolUseFailure: [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: `\\\"${node}\\\" \\\"${hook('secrets-tripwire.js')}\\\"` }] }],\n" +
    "};\n" +
    "fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\\n');\n",
};
for (const [name, body] of Object.entries(STUB)) fs.writeFileSync(path.join(src, name), body);

// Copy the real updater into the throwaway repo so it resolves OUR temp manifest (beside it in hooks/).
fs.copyFileSync(REAL_SCRIPT, path.join(repo, "hooks", "refresh-guard.mjs"));
fs.copyFileSync(path.join(path.dirname(REAL_SCRIPT), "secrets-guard.r774.manifest.json"),
  path.join(repo, "hooks", "secrets-guard.r774.manifest.json"));
fs.copyFileSync(path.join(path.dirname(REAL_SCRIPT), "secrets-guard.2026-10-05.manifest.json"),
  path.join(repo, "hooks", "secrets-guard.2026-10-05.manifest.json"));
fs.copyFileSync(path.join(path.dirname(REAL_SCRIPT), "secrets-guard.2026-11-17.manifest.json"),
  path.join(repo, "hooks", "secrets-guard.2026-11-17.manifest.json"));
fs.copyFileSync(path.join(path.dirname(REAL_SCRIPT), "secrets-guard.2026-11-23.manifest.json"),
  path.join(repo, "hooks", "secrets-guard.2026-11-23.manifest.json"));
fs.copyFileSync(path.join(path.dirname(REAL_SCRIPT), "secrets-guard.legacy.identities.json"),
  path.join(repo, "hooks", "secrets-guard.legacy.identities.json"));
// Pinned by its hash inside refresh-guard.mjs (not the manifest), so it is copied unchanged.
fs.copyFileSync(path.join(path.dirname(REAL_SCRIPT), "secrets-guard.course-deployed.identities.json"),
  path.join(repo, "hooks", "secrets-guard.course-deployed.identities.json"));
fs.copyFileSync(path.join(path.dirname(REAL_SCRIPT), "secrets-guard.workshop-installer.identities.json"),
  path.join(repo, "hooks", "secrets-guard.workshop-installer.identities.json"));
fs.copyFileSync(path.join(path.dirname(REAL_SCRIPT), "secrets-guard.project-guard.identities.json"),
  path.join(repo, "hooks", "secrets-guard.project-guard.identities.json"));
fs.copyFileSync(path.join(path.dirname(REAL_SCRIPT), "secrets-guard.installer-deployed.identities.json"),
  path.join(repo, "hooks", "secrets-guard.installer-deployed.identities.json"));
const LOCAL_FILES = {};
for (const [name, source] of REAL_LOCAL_FILES) {
  const body = fs.readFileSync(source);
  LOCAL_FILES[name] = body;
  fs.copyFileSync(source, path.join(repo, "hooks", name));
}
const manifestPath = path.join(repo, "hooks", "secrets-guard.manifest.json");
const writeManifest = (ref, bodies) => fs.writeFileSync(manifestPath, JSON.stringify({
  ref,
  files: Object.fromEntries(Object.entries(bodies).map(([n, b]) => [n, sha256(b)])),
  local_files: {
    ...Object.fromEntries(Object.entries(LOCAL_FILES).map(([n, b]) => [n, sha256(normalizeLf(b))])),
    "secrets-guard.r774.manifest.json": sha256(normalizeLf(fs.readFileSync(path.join(repo, "hooks", "secrets-guard.r774.manifest.json")))),
    "secrets-guard.2026-10-05.manifest.json": sha256(normalizeLf(fs.readFileSync(path.join(repo, "hooks", "secrets-guard.2026-10-05.manifest.json")))),
    "secrets-guard.2026-11-17.manifest.json": sha256(normalizeLf(fs.readFileSync(path.join(repo, "hooks", "secrets-guard.2026-11-17.manifest.json")))),
    "secrets-guard.2026-11-23.manifest.json": sha256(normalizeLf(fs.readFileSync(path.join(repo, "hooks", "secrets-guard.2026-11-23.manifest.json")))),
    "secrets-guard.legacy.identities.json": sha256(normalizeLf(fs.readFileSync(path.join(repo, "hooks", "secrets-guard.legacy.identities.json")))),
  },
}, null, 2));

const run = (args = []) => spawnSync(process.execPath, [path.join(repo, "hooks", "refresh-guard.mjs"), ...args], {
  env: { ...process.env, HOME: home, USERPROFILE: home, GUARD_SOURCE_DIR: src },
  encoding: "utf8",
});
const installerRuns = () => {
  const f = path.join(home, ".claude", "installer-runs.txt");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).length : 0;
};
const installed = (name) => {
  const f = path.join(home, ".claude", "hooks", name);
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null;
};
const codexInstalled = (name) => {
  const f = path.join(home, ".codex", "hooks", name);
  return fs.existsSync(f) ? fs.readFileSync(f) : null;
};

// === Phase 0: the Node path written into every hook command ===
// Importing the real script must NOT run the installer (isMainModule guards that).
const { pickStableNode } = await import(pathToFileURL(REAL_SCRIPT).href);
check("importing refresh-guard.mjs installs nothing", !fs.existsSync(path.join(home, ".claude")) && !fs.existsSync(path.join(home, ".codex")));
{
  // process.execPath through Homebrew's symlink is the versioned Cellar path, which `brew upgrade node`
  // deletes. The picker must return the launcher instead, but only when it is the SAME binary.
  const cellar = "/opt/homebrew/Cellar/node/25.6.1/bin/node";
  const brewOnly = (p) => (p === "/opt/homebrew/bin/node" || p === cellar ? cellar : null);
  check("Homebrew Cellar path is replaced by the stable launcher",
    pickStableNode(cellar, ["/opt/homebrew/bin/node", "/usr/local/bin/node"], brewOnly) === "/opt/homebrew/bin/node");
  const nvmNode = "/Users/s/.nvm/versions/node/v25.6.1/bin/node";
  const otherNode = (p) => (p === "/opt/homebrew/bin/node" ? "/opt/homebrew/Cellar/node/24.0.0/bin/node" : p === nvmNode ? p : null);
  check("a launcher for a DIFFERENT Node is never substituted", pickStableNode(nvmNode, ["/opt/homebrew/bin/node"], otherNode) === nvmNode);
  check("no launcher present keeps execPath", pickStableNode(cellar, ["/opt/homebrew/bin/node"], (p) => (p === cellar ? cellar : null)) === cellar);
  check("unresolvable execPath is returned unchanged", pickStableNode("/nowhere/node", ["/opt/homebrew/bin/node"], () => null) === "/nowhere/node");
  if (process.platform === "win32") {
    const exe = "C:\\Program Files\\nodejs\\node.exe";
    check("Windows path comparison ignores case", pickStableNode("c:\\program files\\nodejs\\node.exe", [exe], (p) => p.toUpperCase()) === exe);
  }
}
// What THIS machine's install should write: the launcher when Node came from Homebrew or Program
// Files, otherwise the running binary. Every hook command below must use exactly this path.
const expectedNode = pickStableNode(process.execPath).split(path.sep).join("/");
const hookNodeOf = (command) => (typeof command === "string" ? command.match(/^"([^"]+)"/)?.[1] ?? null : null);

// === Phase A: missing install is detected; valid pinned manifest installs and verifies ===
writeManifest("test-ref", STUB);
const missing = run(["--check"]);
check("missing user-global installation fails health check", missing.status !== 0 && /On-disk status: incomplete/.test(missing.stdout));
const missingSession = run(["--session-check"]);
check("session check reports missing protection without blocking startup", missingSession.status === 0 && /run node hooks\/refresh-guard\.mjs/.test(missingSession.stdout));

const a1 = run();
if (a1.status !== 0) console.error(`[first-run fixture] ${a1.stderr}`);
check("first run succeeds", a1.status === 0);
check("all three hooks installed", STUB["secrets-guard.js"] === installed("secrets-guard.js")
  && STUB["install.mjs"] === installed("install.mjs")
  && STUB["secrets-tripwire.js"] === installed("secrets-tripwire.js"));
check("Claude receives the checksum-pinned AWS credential supplement",
  LOCAL_FILES["aws-credential-patterns.mjs"].equals(Buffer.from(installed("aws-credential-patterns.mjs")))
  && LOCAL_FILES["aws-credential-guard.mjs"].equals(Buffer.from(installed("aws-credential-guard.mjs")))
  && LOCAL_FILES["aws-credential-tripwire.mjs"].equals(Buffer.from(installed("aws-credential-tripwire.mjs"))));
check("Codex receives the pinned hooks and reviewed adapters",
  Buffer.from(STUB["secrets-guard.js"]).equals(codexInstalled("secrets-guard.js"))
  && Buffer.from(STUB["secrets-tripwire.js"]).equals(codexInstalled("secrets-tripwire.js"))
  && LOCAL_FILES["aws-credential-patterns.mjs"].equals(codexInstalled("aws-credential-patterns.mjs"))
  && LOCAL_FILES["codex-secrets-guard.mjs"].equals(codexInstalled("codex-secrets-guard.mjs"))
  && LOCAL_FILES["codex-secrets-tripwire.mjs"].equals(codexInstalled("codex-secrets-tripwire.mjs")));
const claudeSettings = JSON.parse(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"));
check("Claude AWS supplement covers every local tool path before and after use",
  claudeSettings.hooks.PreToolUse.some((group) =>
    group.matcher === "*"
    && group.hooks?.[0]?.command?.includes("aws-credential-guard.mjs"))
  && claudeSettings.hooks.PostToolUse.some((group) =>
    group.matcher === "*" && group.hooks?.[0]?.command?.includes("aws-credential-tripwire.mjs"))
  && claudeSettings.hooks.PostToolUseFailure.some((group) =>
    group.matcher === "*" && group.hooks?.[0]?.command?.includes("aws-credential-tripwire.mjs")));
check("every Claude hook command runs the stable Node path (canonical guard via CLAUDE_HOOK_NODE, supplements directly)",
  ["PreToolUse", "PostToolUse", "PostToolUseFailure"].every((event) =>
    claudeSettings.hooks[event].every((group) => group.hooks.every((hook) => hookNodeOf(hook.command) === expectedNode))));
const codexHooksPath = path.join(home, ".codex", "hooks.json");
const codexHooks = JSON.parse(fs.readFileSync(codexHooksPath, "utf8"));
// Codex runs `command` through the session's shell (PowerShell on Windows), so these register a
// platform launcher (.cmd / .sh) rather than the adapter directly. A quoted `"<node>" "<script>"`
// value fails to launch there, and Codex FAILS OPEN.
const launcherExt = process.platform === "win32" ? ".cmd" : ".sh";
const codexLauncher = (base) => `${base}${launcherExt}`;
// Launch a hooks.json command the way Codex does: `cmd /C "<command>"` (raw) when no shell is known,
// `<powershell> -NoProfile -Command <command>` for a Windows PowerShell session, `sh -c` elsewhere.
const CODEX_HOOK_SHELLS = process.platform === "win32"
  ? {
      "cmd /C": (command, input) => spawnSync("cmd.exe", ["/C", `"${command}"`], { input, encoding: "utf8", windowsVerbatimArguments: true }),
      "Windows PowerShell": (command, input) => spawnSync("powershell.exe", ["-NoProfile", "-Command", command], { input, encoding: "utf8" }),
      "PowerShell 7": (command, input) => spawnSync("pwsh.exe", ["-NoProfile", "-Command", command], { input, encoding: "utf8" }),
    }
  : { "sh -c": (command, input) => spawnSync("sh", ["-c", command], { input, encoding: "utf8" }) };
// The canonical guard is stubbed to allow here, so leak payloads use a rule the ADAPTER owns (its
// AWS credential scan). The value is assembled from fragments and is not a real key.
const leakPayload = JSON.stringify({ tool_name: "Bash", tool_input: { command: `echo ${"ASIA" + "ABCDEFGH12345678"}` } });
const deniedThrough = (result) => {
  if (result.error || result.status !== 0 || !result.stdout) return false;
  try { return JSON.parse(result.stdout)?.hookSpecificOutput?.permissionDecision === "deny"; } catch { return false; }
};
check("Codex supplemental PreToolUse covers every local tool path",
  codexHooks.hooks.PreToolUse.some((group) =>
    group.matcher === "*"
    && group.hooks?.[0]?.command?.includes(codexLauncher("codex-secrets-guard"))));
check("Codex PostToolUse uses the names-only compatibility adapter",
  codexHooks.hooks.PostToolUse.some((group) =>
    group.matcher === "*"
    && group.hooks?.[0]?.command?.includes(codexLauncher("codex-secrets-tripwire"))));
check(process.platform === "win32"
    ? "Codex hook command is `cmd /d /c \"<launcher>\"` (survives PowerShell and a space in the path)"
    : "Codex hook command is the bare launcher path",
  ["PreToolUse", "PostToolUse"].every((event) => codexHooks.hooks[event].every((group) =>
    group.hooks.every((hook) => process.platform === "win32"
      ? /^cmd \/d \/c "[^"]+\.cmd"$/.test(hook.command)
      : typeof hook.command === "string" && !/^\s*"/.test(hook.command)))));
check("Codex launcher execs the stable Node path", (() => {
  const p = path.join(home, ".codex", "hooks", codexLauncher("codex-secrets-guard"));
  // The launcher body quotes the path as the OS spells it; compare on forward slashes.
  const quoted = fs.readFileSync(p, "utf8").match(/"([^"]+)"/)?.[1] ?? "";
  return quoted.split(path.sep).join("/") === expectedNode;
})());
check("Codex launcher exists on disk and invokes its adapter", (() => {
  const p = path.join(home, ".codex", "hooks", codexLauncher("codex-secrets-guard"));
  return fs.existsSync(p) && fs.readFileSync(p, "utf8").includes("codex-secrets-guard.mjs");
})());
// Codex 0.140 and older parse ~/.codex/hooks.json with a STRICT schema: any unknown top-level field
// makes it reject the whole file, warn, and load NO hooks, reporting
// `unknown field \`description\`, expected \`hooks\``. Silent by design gap — the file exists, every
// on-disk health check passes, and the guard simply never runs. Keep this file schema-exact.
check("Codex hooks.json carries no top-level field other than `hooks`",
  JSON.stringify(Object.keys(codexHooks)) === JSON.stringify(["hooks"]));
// The regression test that actually matters: drive the FULL chain the way Codex does, by running the
// registered command through each shell Codex may use, with a leak payload on stdin. Proves the
// guard can be REACHED, which no on-disk hash check can. Codex sends Claude's dialect (tool_name
// "Bash", command a string). A shell that is not installed here is reported and skipped.
for (const [shell, launch] of Object.entries(CODEX_HOOK_SHELLS)) {
  const probe = launch(codexHooks.hooks.PreToolUse[0].hooks[0].command, leakPayload);
  if (probe.error?.code === "ENOENT") { console.log(`skip - ${shell} is not installed on this machine`); continue; }
  check(`leak payload through the registered hook command is DENIED under ${shell} (end-to-end chain)`, deniedThrough(probe));
}
check("installer ran once", installerRuns() === 1);
check("first run verifies user-global on-disk scope", /on-disk installation verified/.test(a1.stdout));
check("installer distinguishes runtime activation from disk health",
  /Runtime activation is not observable/.test(a1.stdout) && /Manual proof required/.test(a1.stdout));

const healthy = run(["--check"]);
check("healthy user-global installation passes check mode", healthy.status === 0 && /On-disk status: healthy/.test(healthy.stdout));
check("human check requires manual runtime proof",
  /Runtime activation: not observable/.test(healthy.stdout) && /Manual proof required/.test(healthy.stdout));
const healthyJson = run(["--check", "--json"]);
const parsedHealthyJson = JSON.parse(healthyJson.stdout);
check("JSON check reports deterministic per-client disk health",
  healthyJson.status === 0
  && parsedHealthyJson.schemaVersion === 1
  && parsedHealthyJson.onDisk.status === "healthy"
  && parsedHealthyJson.onDisk.claude.status === "healthy"
  && parsedHealthyJson.onDisk.codex.status === "healthy"
  && parsedHealthyJson.runtime.status === "manual-proof-required"
  && parsedHealthyJson.runtime.observableFromInstaller === false
  && parsedHealthyJson.ownership.status === "installer-managed"
  && Array.isArray(parsedHealthyJson.ownership.clients)
  && parsedHealthyJson.ownership.clients.join(",") === "claude,codex");
check("shareable JSON check excludes private receipt paths and source location",
  !healthyJson.stdout.includes(home)
  && !healthyJson.stdout.includes(repo)
  && !healthyJson.stdout.includes("receiptPath")
  && !healthyJson.stdout.includes("\"location\""));
check("healthy installer check has ordered read-only stage proof",
  parsedHealthyJson.firstFailedStage === null && parsedHealthyJson.lastGoodStage === "FINAL_REPORT"
  && parsedHealthyJson.writesAttempted === false && parsedHealthyJson.rollback === "NOT_NEEDED");
const receiptPath = path.join(home, ".claude", "hooks", "aibl-installer-guard-receipt.json");
const validReceipt = fs.readFileSync(receiptPath);
// A textual reference is not an invocation. Neither inspection nor its diagnostic may execute
// arbitrary launcher bytes to decide whether they are safe.
{
  const target = path.join(home, ".codex", "hooks", codexLauncher("codex-secrets-guard"));
  const original = fs.readFileSync(target);
  const noop = process.platform === "win32"
    ? "@echo off\r\nrem codex-secrets-guard.mjs\r\nexit /b 0\r\n"
    : "#!/bin/sh\n# codex-secrets-guard.mjs\nexit 0\n";
  fs.writeFileSync(target, noop);
  const result = run(["--check", "--json"]);
  const report = JSON.parse(result.stdout);
  check("comment-only no-op launcher fails closed without downstream writes",
    result.status !== 0 && report.onDisk.codex.status === "incomplete"
    && report.writesAttempted === false && report.firstFailedStage !== null);
  const marker = path.join(root, "inspection-executed");
  fs.writeFileSync(target, process.platform === "win32"
    ? `@echo off\r\necho invoked > "${marker}"\r\n`
    : `#!/bin/sh\nprintf invoked > "${marker}"\n`);
  const staticInspection = run(["--check", "--json"]);
  check("static inspection never invokes installed launcher bytes",
    staticInspection.status !== 0 && !fs.existsSync(marker));
  fs.writeFileSync(target, original);
  const wrongTarget = original.toString("utf8").replace("codex-secrets-guard.mjs", "codex-secrets-tripwire.mjs");
  for (const [name, body] of [
    ["wrong-adapter", wrongTarget],
    ["extra-command", original.toString("utf8") + (process.platform === "win32" ? "echo extra\r\n" : "echo extra\n")],
    ["missing-node", original.toString("utf8").replace(/"[^"]+"/, `"${path.join(root, "missing", "node")}"`)],
  ]) {
    fs.writeFileSync(target, body);
    const failed = run(["--check", "--json"]);
    const failedReport = JSON.parse(failed.stdout);
    check(`${name} launcher fails at inspection and exposes no private bytes`,
      failed.status !== 0 && failedReport.onDisk.codex.status === "incomplete"
      && failedReport.writesAttempted === false && !failed.stdout.includes(home)
      && !failed.stdout.includes(root));
  }
  fs.writeFileSync(target, original);
  if (process.platform !== "win32") {
    const execute = () => spawnSync(target, [], {
      env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home },
      input: '{}', encoding: "utf8", timeout: 5000,
    });
    check("Unix LF registered launcher executes the disposable guard route", execute().status === 0);
    fs.writeFileSync(target, original.toString("utf8").replaceAll("\r\n", "\n").replaceAll("\n", "\r\n"));
    const bytesBefore = fs.readFileSync(target);
    const execution = execute();
    check("Unix CRLF negative control cannot execute its shebang", execution.status !== 0);
    const inspected = run(["--check", "--json"]);
    const observed = JSON.parse(inspected.stdout);
    const discriminator = JSON.stringify({ lineEndings: "CRLF", executionCompleted: execution.status === 0,
      inspectorHealthy: observed.onDisk.codex.status === "healthy", firstFailedStage: observed.firstFailedStage,
      lastGoodStage: observed.lastGoodStage, failureClass: observed.failureClass,
      writesAttempted: observed.writesAttempted, nextSafeAction: "reject Unix CRLF at launcher inspection" });
    check(`Unix CRLF inspection must reject a proven non-executable route: ${discriminator}`,
      inspected.status !== 0 && observed.firstFailedStage === "INSTALLED_INSPECTION"
      && observed.lastGoodStage === "OWNER_BINDING" && observed.onDisk.codex.status === "incomplete"
      && observed.failureClass === "LAUNCHER_LINE_ENDINGS_INVALID"
      && observed.nextSafeAction?.action === "inspect-private-launcher-line-endings"
      && observed.nextSafeAction.approvalRequired === false);
    check("Unix CRLF read-only inspection preserves bytes and runs no write stages",
      bytesBefore.equals(fs.readFileSync(target)) && observed.writesAttempted === false
      && observed.writesCommitted === false);
    fs.writeFileSync(target, original);
    for (const name of ["codex-secrets-guard", "codex-secrets-tripwire"]) {
      const launcher = path.join(home, ".codex", "hooks", codexLauncher(name));
      const canonical = fs.readFileSync(launcher);
      const lf = canonical.toString("utf8").replaceAll("\r\n", "\n");
      for (const [kind, body] of [["CRLF", lf.replaceAll("\n", "\r\n")],
        ["mixed", lf.replace("\n", "\r\n")]]) {
        fs.writeFileSync(launcher, body);
        const checked = run(["--check", "--json"]);
        const report = JSON.parse(checked.stdout);
        check(`${name} ${kind} line endings fail closed at inspection`,
          checked.status !== 0 && report.failureClass === "LAUNCHER_LINE_ENDINGS_INVALID"
          && report.firstFailedStage === "INSTALLED_INSPECTION"
          && report.lastGoodStage === "OWNER_BINDING" && report.writesAttempted === false
          && report.stages.find(stage => stage.id === "SOURCE_VERIFY")?.status === "NOT_RUN");
      }
      fs.writeFileSync(launcher, canonical);
    }
    fs.chmodSync(target, 0o600);
    check("non-executable launcher cannot earn healthy", run(["--check", "--json"]).status !== 0);
    fs.chmodSync(target, 0o700);
  }
  check("restored canonical launcher remains healthy", run(["--check", "--json"]).status === 0);
}
const movedReceipt = JSON.parse(validReceipt);
movedReceipt.source.location = "/previous-installer-checkout";
fs.writeFileSync(receiptPath, JSON.stringify(movedReceipt));
const movedSourceCheck = run(["--check", "--json"]);
check("moving the source clone does not invalidate independently verified ownership",
  movedSourceCheck.status === 0 && JSON.parse(movedSourceCheck.stdout).ownership.status === "installer-managed");
fs.writeFileSync(receiptPath, validReceipt);
fs.writeFileSync(receiptPath, "{broken");
const damagedReceipt = run(["--check", "--json"]);
check("damaged ownership receipt is reported without hiding healthy guard files",
  damagedReceipt.status !== 0 && JSON.parse(damagedReceipt.stdout).ownership.status === "invalid");
check("damaged receipt fails OWNER_BINDING with downstream NOT_RUN", (() => {
  const report = JSON.parse(damagedReceipt.stdout);
  return report.firstFailedStage === "OWNER_BINDING" && report.lastGoodStage === "OWNER_DISCOVERY"
    && report.failureClass === "OWNERSHIP_INVALID"
    && report.stages.find((stage) => stage.id === "INSTALLED_INSPECTION")?.status === "NOT_RUN";
})());
const badJsonMode = run(["--json"]);
check("--json is accepted only with --check", badJsonMode.status !== 0 && /Use --json with --check/.test(badJsonMode.stderr));
const healthySession = run(["--session-check"]);
check("invalid ownership warns during nonblocking session check", healthySession.status === 0 && /ownership/i.test(healthySession.stdout));
fs.writeFileSync(receiptPath, validReceipt);

const a2 = run();
check("second run succeeds with nothing changed", a2.status === 0 && /already current/.test(a2.stdout));
check("installer ALWAYS re-runs to repair settings even when no file changed", installerRuns() === 2);

{
  const custom = path.join(root, "custom-hooks");
  fs.mkdirSync(custom);
  const customCodex = path.join(custom, codexLauncher("codex-secrets-guard"));
  const priorCodex = fs.readFileSync(codexHooksPath);
  const codex = JSON.parse(priorCodex);
  codex.hooks.PreToolUse.push({ matcher: "*", hooks: [{ type: "command", command: customCodex }] });
  fs.writeFileSync(codexHooksPath, JSON.stringify(codex));
  const preserve = run();
  const afterCodex = JSON.parse(fs.readFileSync(codexHooksPath, "utf8"));
  check("same-basename custom Codex hooks outside managed directories survive refresh",
    preserve.status === 0
      && afterCodex.hooks.PreToolUse.some((group) => group.hooks.some((hook) => hook.command === customCodex)));
  fs.writeFileSync(codexHooksPath, priorCodex);
}

// === Phase B: stale wiring, missing files, stale files, and malformed settings are diagnosed ===
const settingsPath = path.join(home, ".claude", "settings.json");
const canonicalSettings = fs.readFileSync(settingsPath, "utf8");
const staleSettings = JSON.parse(canonicalSettings);
staleSettings.hooks.PreToolUse[0].matcher = "Bash|PowerShell|Write|Edit|MultiEdit|NotebookEdit";
fs.writeFileSync(settingsPath, JSON.stringify(staleSettings, null, 2));
const missingRead = run(["--check", "--json"]);
check("a registration missing only Read fails the current on-disk check",
  missingRead.status !== 0 && JSON.parse(missingRead.stdout).failureClass === "REGISTRATION_INVALID");
staleSettings.hooks.PreToolUse[0].matcher = "Bash|PowerShell";
fs.writeFileSync(settingsPath, JSON.stringify(staleSettings, null, 2));
const staleMatcher = run(["--check"]);
check("old narrow matcher is unhealthy", staleMatcher.status !== 0 && /canonical matcher group/.test(staleMatcher.stdout));
const repairedMatcher = run();
check("normal refresh repairs stale settings wiring", repairedMatcher.status === 0 && /on-disk installation verified/.test(repairedMatcher.stdout));

const disabledSettings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
disabledSettings.disableAllHooks = true;
fs.writeFileSync(settingsPath, JSON.stringify(disabledSettings, null, 2));
const disabled = run(["--check"]);
check("disableAllHooks prevents a healthy global status", disabled.status !== 0 && /disableAllHooks enabled/.test(disabled.stdout));
const disabledRepair = run();
check("refresh does not silently override the user's disableAllHooks choice", disabledRepair.status !== 0);
delete disabledSettings.disableAllHooks;
fs.writeFileSync(settingsPath, JSON.stringify(disabledSettings, null, 2));

const missingDenySettings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
missingDenySettings.permissions.deny = missingDenySettings.permissions.deny.slice(1);
fs.writeFileSync(settingsPath, JSON.stringify(missingDenySettings, null, 2));
const missingDeny = run(["--check"]);
check("missing read-deny rules are unhealthy", missingDeny.status !== 0 && /read deny rules are incomplete/.test(missingDeny.stdout));
check("refresh repairs missing read-deny rules", run().status === 0);

const missingNodeSettings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
missingNodeSettings.hooks.PreToolUse[0].hooks[0].command = `"${path.join(root, "missing-node")}" "${path.join(home, ".claude", "hooks", "secrets-guard.js")}"`;
fs.writeFileSync(settingsPath, JSON.stringify(missingNodeSettings, null, 2));
const missingNode = run(["--check"]);
check("missing absolute Node runtime is unhealthy", missingNode.status !== 0 && /missing or non-absolute Node runtime/.test(missingNode.stdout));
check("refresh repairs the stale Node runtime path", run().status === 0);
check("the repaired command uses the stable Node path (the brew-upgrade case, fixed by one re-run)",
  hookNodeOf(JSON.parse(fs.readFileSync(settingsPath, "utf8")).hooks.PreToolUse[0].hooks[0].command) === expectedNode);

const staleCodex = JSON.parse(fs.readFileSync(codexHooksPath, "utf8"));
staleCodex.hooks.PreToolUse.find((group) =>
  group.hooks?.some((hook) => hook.command?.includes(codexLauncher("codex-secrets-guard"))),
).matcher = "Bash";
fs.writeFileSync(codexHooksPath, JSON.stringify(staleCodex, null, 2));
const staleCodexMatcher = run(["--check"]);
check("stale Codex matcher is unhealthy", staleCodexMatcher.status !== 0 && /Codex:.*canonical matcher group/.test(staleCodexMatcher.stdout));
check("refresh repairs Codex supplemental PreToolUse to all local tools", run().status === 0
  && JSON.parse(fs.readFileSync(codexHooksPath, "utf8")).hooks.PreToolUse.some((group) =>
    group.matcher === "*" && group.hooks?.some((hook) => hook.command?.includes(codexLauncher("codex-secrets-guard")))));

const narrowCodexPost = JSON.parse(fs.readFileSync(codexHooksPath, "utf8"));
narrowCodexPost.hooks.PostToolUse.find((group) =>
  group.hooks?.some((hook) => hook.command?.includes(codexLauncher("codex-secrets-tripwire"))),
).matcher = "Bash|PowerShell";
fs.writeFileSync(codexHooksPath, JSON.stringify(narrowCodexPost, null, 2));
const narrowCodexPostStatus = run(["--check"]);
check("shell-only Codex PostToolUse coverage is unhealthy",
  narrowCodexPostStatus.status !== 0 && /Codex:.*canonical matcher group/.test(narrowCodexPostStatus.stdout));
check("refresh widens Codex PostToolUse to all local tool paths", run().status === 0
  && JSON.parse(fs.readFileSync(codexHooksPath, "utf8")).hooks.PostToolUse.some((group) =>
    group.matcher === "*" && group.hooks?.some((hook) => hook.command?.includes(codexLauncher("codex-secrets-tripwire")))));

// An install that already carries the schema-breaking `description` must be REPAIRED, not merely
// left alone. Earlier releases wrote it, so a returning student has an inert guard sitting on disk.
const withDescription = JSON.parse(fs.readFileSync(codexHooksPath, "utf8"));
withDescription.description = "User-global secret protection installed by Agent Native OS.";
fs.writeFileSync(codexHooksPath, JSON.stringify(withDescription, null, 2));
const descriptionRepair = run();
check("a pre-existing `description` field is removed from Codex hooks.json",
  descriptionRepair.status === 0
  && JSON.stringify(Object.keys(JSON.parse(fs.readFileSync(codexHooksPath, "utf8")))) === JSON.stringify(["hooks"]));
check("the `description` repair is reported in plain language",
  /Removed a `description` field from ~\/\.codex\/hooks\.json/.test(descriptionRepair.stdout));

const codexConfigPath = path.join(home, ".codex", "config.toml");
fs.writeFileSync(codexConfigPath, "[features]\nhooks = false\n");
const codexDisabled = run(["--check"]);
check("Codex feature flag cannot silently disable the guard", codexDisabled.status !== 0 && /disables lifecycle hooks/.test(codexDisabled.stdout));
fs.writeFileSync(codexConfigPath, "[features]\nhooks = true\n");
check("enabled Codex hooks feature restores healthy status", run(["--check"]).status === 0);

const narrowClaudeSupplement = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
narrowClaudeSupplement.hooks.PreToolUse.find((group) =>
  group.hooks?.some((hook) => hook.command?.includes("aws-credential-guard.mjs")),
).matcher = "Bash|PowerShell|Write|Edit|MultiEdit|NotebookEdit";
narrowClaudeSupplement.hooks.PostToolUse.find((group) =>
  group.hooks?.some((hook) => hook.command?.includes("aws-credential-tripwire.mjs")),
).matcher = "Bash|PowerShell";
fs.writeFileSync(settingsPath, JSON.stringify(narrowClaudeSupplement, null, 2));
const narrowClaudeSupplementStatus = run(["--check"]);
check("narrow Claude AWS supplement is unhealthy",
  narrowClaudeSupplementStatus.status !== 0 && /Claude Code:.*canonical matcher group/.test(narrowClaudeSupplementStatus.stdout));
check("refresh restores all-tool Claude AWS input and output coverage", run().status === 0
  && JSON.parse(fs.readFileSync(settingsPath, "utf8")).hooks.PreToolUse.some((group) =>
    group.matcher === "*" && group.hooks?.some((hook) => hook.command?.includes("aws-credential-guard.mjs"))));

fs.rmSync(path.join(home, ".claude", "hooks", "secrets-tripwire.js"));
const missingTripwire = run(["--check"]);
check("missing tripwire is unhealthy", missingTripwire.status !== 0 && /secrets-tripwire\.js is missing/.test(missingTripwire.stdout));
check("refresh restores a missing tripwire", run().status === 0);

fs.rmSync(path.join(home, ".claude", "hooks", "aws-credential-guard.mjs"));
const missingAwsSupplement = run(["--check"]);
check("missing Claude AWS supplement is unhealthy",
  missingAwsSupplement.status !== 0 && /aws-credential-guard\.mjs is missing/.test(missingAwsSupplement.stdout));
check("refresh restores a missing Claude AWS supplement", run().status === 0);

fs.writeFileSync(path.join(home, ".claude", "hooks", "secrets-guard.js"), "#!/usr/bin/env node\n// stale\n");
const staleGuard = run(["--check"]);
check("stale guard bytes are unhealthy", staleGuard.status !== 0 && /does not match the pinned release/.test(staleGuard.stdout));
check("refresh restores stale guard bytes", run().status === 0);

const validSettings = fs.readFileSync(settingsPath, "utf8");
fs.writeFileSync(settingsPath, "SYNTHETIC_PRIVATE_SETTINGS_BODY");
const malformed = run(["--check"]);
check("malformed user settings fail closed", malformed.status !== 0 && /not valid JSON/.test(malformed.stdout));
const malformedJson = run(["--check", "--json"]);
check("malformed settings JSON omits source body and parser exception text",
  malformedJson.status !== 0
  && !malformedJson.stdout.includes("SYNTHETIC_PRIVATE_SETTINGS_BODY")
  && !malformedJson.stdout.includes("Unexpected token"));
check("malformed settings report points to private inspection before another install",
  JSON.parse(malformedJson.stdout).failureClass === "SETTINGS_INVALID"
  && JSON.parse(malformedJson.stdout).nextSafeAction.action === "review-private-settings"
  && JSON.parse(malformedJson.stdout).nextSafeAction.approvalRequired === false);
const malformedRepair = run();
check("refresh does not overwrite malformed user settings", malformedRepair.status !== 0);
fs.writeFileSync(settingsPath, validSettings);

const validCodexHooks = fs.readFileSync(codexHooksPath, "utf8");
fs.writeFileSync(codexHooksPath, "{ not json");
const malformedCodex = run(["--check"]);
check("malformed Codex hooks fail closed", malformedCodex.status !== 0 && /hooks\.json is not valid JSON/.test(malformedCodex.stdout));
const malformedCodexRepair = run();
check("refresh does not overwrite malformed Codex hooks", malformedCodexRepair.status !== 0
  && fs.readFileSync(codexHooksPath, "utf8") === "{ not json");
fs.writeFileSync(codexHooksPath, validCodexHooks);

// === Phase C: tampered source (hash != manifest) -> fail safe, no partial write ===
fs.writeFileSync(path.join(src, "secrets-guard.js"), "#!/usr/bin/env node\n// tampered\nprocess.exit(0);\n");
const runsBeforeTamper = installerRuns();
const b = run();
check("tampered download is rejected (non-zero exit)", b.status !== 0);
check("tamper error explains the hash mismatch", /does not match the pinned release hash/.test(b.stderr));
check("no partial write: installed guard is still the pinned bytes", installed("secrets-guard.js") === STUB["secrets-guard.js"]);
check("installer did NOT run on the rejected update", installerRuns() === runsBeforeTamper);
fs.writeFileSync(path.join(src, "secrets-guard.js"), STUB["secrets-guard.js"]); // restore

const codexAdapterPath = path.join(repo, "hooks", "codex-secrets-guard.mjs");
const validCodexAdapter = fs.readFileSync(codexAdapterPath);
fs.writeFileSync(codexAdapterPath, "#!/usr/bin/env node\n// tampered\n");
const tamperedAdapter = run();
check("tampered Codex adapter is rejected", tamperedAdapter.status !== 0 && /does not match its reviewed manifest hash/.test(tamperedAdapter.stderr));
check("installed Codex adapter remains the reviewed bytes",
  LOCAL_FILES["codex-secrets-guard.mjs"].equals(codexInstalled("codex-secrets-guard.mjs")));
fs.writeFileSync(codexAdapterPath, validCodexAdapter);

const supplementPath = path.join(repo, "hooks", "aws-credential-patterns.mjs");
const validSupplement = fs.readFileSync(supplementPath);
fs.writeFileSync(supplementPath, "// tampered AWS supplement\n");
const tamperedSupplement = run();
check("tampered AWS supplement is rejected",
  tamperedSupplement.status !== 0 && /does not match its reviewed manifest hash/.test(tamperedSupplement.stderr));
check("installed Claude AWS supplement remains the reviewed bytes",
  LOCAL_FILES["aws-credential-patterns.mjs"].equals(Buffer.from(installed("aws-credential-patterns.mjs"))));
fs.writeFileSync(supplementPath, validSupplement);

// === Phase E: a CRLF checkout (Git for Windows core.autocrlf=true) is not tampering ===
const lfSupplement = fs.readFileSync(supplementPath);
const crlfSupplement = Buffer.from(lfSupplement.toString("utf8").replaceAll("\n", "\r\n"), "utf8");
fs.writeFileSync(supplementPath, crlfSupplement);
const crlfRun = run();
check("CRLF-only difference passes the guard (Windows checkout)", crlfRun.status === 0);
check("CRLF case says line endings, not tampering",
  /same content, different line endings \(CRLF vs LF\); normalize line endings or see \.gitattributes/.test(crlfRun.stdout));
const crlfHealthy = run(["--check"]);
check("installed CRLF-variant supplement passes the health check", crlfHealthy.status === 0);

const crlfTampered = Buffer.from(`${lfSupplement.toString("utf8").replaceAll("\n", "\r\n")}// real tamper\r\n`, "utf8");
fs.writeFileSync(supplementPath, crlfTampered);
const crlfTamperRun = run();
check("CRLF plus a real modification still fails closed",
  crlfTamperRun.status !== 0 && /does not match its reviewed manifest hash/.test(crlfTamperRun.stderr));
check("real tamper keeps the tampering error, not the line-endings note",
  !/different line endings/.test(crlfTamperRun.stdout) && !/different line endings/.test(crlfTamperRun.stderr));
check("no partial write: installed supplement is still the reviewed content",
  normalizeLf(Buffer.from(installed("aws-credential-patterns.mjs"))).equals(normalizeLf(LOCAL_FILES["aws-credential-patterns.mjs"])));

// A bare trailing CR is not a line-ending difference; it is a byte change and must fail closed.
const trailingCr = Buffer.from(`${lfSupplement.toString("utf8").replace(/\n$/, "")}\r`, "utf8");
fs.writeFileSync(supplementPath, trailingCr);
const trailingCrRun = run();
check("appended bare CR (no final newline) still fails closed",
  trailingCrRun.status !== 0 && /does not match its reviewed manifest hash/.test(trailingCrRun.stderr));
check("bare-CR tamper is not mislabeled as a line-endings difference",
  !/different line endings/.test(trailingCrRun.stdout) && !/different line endings/.test(trailingCrRun.stderr));
check("no partial write on the bare-CR tamper either",
  normalizeLf(Buffer.from(installed("aws-credential-patterns.mjs"))).equals(normalizeLf(LOCAL_FILES["aws-credential-patterns.mjs"])));
fs.writeFileSync(supplementPath, lfSupplement);
check("restored LF supplement installs cleanly after the CRLF cases", run().status === 0);

// === Phase D: unpinned manifest -> fail safe, never falls back to a mutable branch ===
writeManifest("REPLACE_AT_RELEASE", STUB);
const c = run();
check("unpinned manifest fails safe (non-zero exit)", c.status !== 0);
const unavailableJson = run(["--check", "--json"]);
check("unavailable source still returns one structured failure result", (() => {
  if (unavailableJson.status === 0) return false;
  try {
    const report = JSON.parse(unavailableJson.stdout);
    return report.schemaVersion === 1 && report.firstFailedStage === "SOURCE_VERIFY"
      && report.failureClass === "SOURCE_INTEGRITY" && report.writesAttempted === false;
  } catch { return false; }
})());
// --- a student's own global instruction files are never touched ---
{
  const mine = path.join(root, "mine");
  writeManifest("good", STUB); // the unpinned case above deliberately left a manifest with no ref
  fs.mkdirSync(path.join(mine, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(mine, ".codex"), { recursive: true });
  const claudeMd = ["# My global rules", "Always answer in French.", ""].join("\n");
  const agentsMd = ["# My Codex rules", "Never touch prod.", ""].join("\n");
  const priorSettings = JSON.stringify({ theme: "dark", permissions: { allow: ["Bash(ls:*)"] } }, null, 2) + "\n";
  fs.writeFileSync(path.join(mine, ".claude", "CLAUDE.md"), claudeMd);
  fs.writeFileSync(path.join(mine, ".codex", "AGENTS.md"), agentsMd);
  fs.writeFileSync(path.join(mine, ".claude", "settings.json"), priorSettings);
  const r = spawnSync(process.execPath, [path.join(repo, "hooks", "refresh-guard.mjs")], {
    env: { ...process.env, HOME: mine, USERPROFILE: mine, GUARD_SOURCE_DIR: src }, encoding: "utf8",
  });
  check("install succeeds beside a student's own global files", r.status === 0);
  if (r.status !== 0) console.error(`[global-files case] exit ${r.status}\n${r.stderr}\n${r.stdout.slice(-400)}`);
  check("student's global ~/.claude/CLAUDE.md is byte-identical after install", fs.readFileSync(path.join(mine, ".claude", "CLAUDE.md"), "utf8") === claudeMd);
  check("student's global ~/.codex/AGENTS.md is byte-identical after install", fs.readFileSync(path.join(mine, ".codex", "AGENTS.md"), "utf8") === agentsMd);
  const merged = JSON.parse(fs.readFileSync(path.join(mine, ".claude", "settings.json"), "utf8"));
  check("student's existing settings keys survive the merge", merged.theme === "dark" && merged.permissions.allow.includes("Bash(ls:*)"));
}

// --- opt-in per app: --claude must not touch ~/.codex, --codex must not touch ~/.claude ---
{
  const only = path.join(root, "only");
  fs.mkdirSync(only, { recursive: true });
  writeManifest("good", STUB);
  const runOnly = (flags) => spawnSync(process.execPath, [path.join(repo, "hooks", "refresh-guard.mjs"), ...flags], {
    env: { ...process.env, HOME: only, USERPROFILE: only, GUARD_SOURCE_DIR: src }, encoding: "utf8",
  });
  const c = runOnly(["--claude", "--diagnostic-json"]);
  const cReport = JSON.parse(c.stdout);
  check("Claude-only install diagnostic cannot certify absent Codex",
    cReport.perClient.claude.protection === "healthy"
    && cReport.perClient.codex.protection === "not selected"
    && cReport.perClient.codex.ownership === "unverified");
  check("--claude installs the Claude guard", c.status === 0 && fs.existsSync(path.join(only, ".claude", "hooks", "secrets-guard.js")));
  check("--claude leaves ~/.codex untouched", !fs.existsSync(path.join(only, ".codex")));
  const cc = runOnly(["--check", "--claude", "--json"]);
  check("--check --claude is healthy and reports Codex as not selected", cc.status === 0 && /"status": "not selected"/.test(cc.stdout));
  check("read-only Claude-only report cannot claim Codex ownership",
    JSON.parse(cc.stdout).perClient.codex.ownership === "unverified");
  const x = runOnly(["--codex", "--diagnostic-json"]);
  const xReport = JSON.parse(x.stdout);
  check("sequential opt-in diagnostic proves retained and selected clients separately",
    xReport.perClient.claude.protection === "healthy"
    && xReport.perClient.claude.ownership === "installer-managed"
    && xReport.perClient.codex.protection === "healthy");
  check("--codex installs the Codex guard", x.status === 0 && fs.existsSync(path.join(only, ".codex", "hooks.json")));
  const both = runOnly(["--check", "--json"]);
  const bothReport = JSON.parse(both.stdout);
  check("after both opt-ins, ownership includes both verified clients",
    both.status === 0 && bothReport.ownership.status === "installer-managed"
      && Array.isArray(bothReport.ownership.clients)
      && bothReport.ownership.clients.join(",") === "claude,codex");
  const codexOnly = path.join(root, "codex-only");
  fs.mkdirSync(codexOnly);
  const codexResult = spawnSync(process.execPath, [path.join(repo, "hooks", "refresh-guard.mjs"), "--codex", "--diagnostic-json"], {
    env: { ...process.env, HOME: codexOnly, USERPROFILE: codexOnly, GUARD_SOURCE_DIR: src }, encoding: "utf8",
  });
  const codexReport = JSON.parse(codexResult.stdout);
  check("Codex-only diagnostic cannot certify absent Claude",
    codexResult.status === 0 && codexReport.perClient.codex.protection === "healthy"
    && codexReport.perClient.claude.protection === "not selected"
    && codexReport.perClient.claude.ownership === "unverified");
}

// A child installer can fail after the hook bytes are committed. The complete managed changed
// set, including settings and the receipt, must then return to its pre-run state.
{
  const faultHome = path.join(root, "late-failure");
  fs.mkdirSync(path.join(faultHome, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(faultHome, ".claude", "settings.json"), JSON.stringify({ theme: "dark" }) + "\n");
  const snapshot = () => {
    const entries = [];
    const visit = (directory) => {
      for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
        const target = path.join(directory, item.name);
        if (item.isDirectory()) visit(target);
        else entries.push([path.relative(faultHome, target), fs.statSync(target).mode & 0o777, fs.readFileSync(target).toString("base64")]);
      }
    };
    visit(faultHome);
    return entries.sort((a, b) => a[0].localeCompare(b[0]));
  };
  const before = snapshot();
  const faultyInstall = "import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';\n" +
    "fs.writeFileSync(path.join(os.homedir(), '.claude', 'settings.json'), JSON.stringify({ theme: 'changed' }));\nprocess.exit(7);\n";
  fs.writeFileSync(path.join(src, "install.mjs"), faultyInstall);
  writeManifest("late-failure", { ...STUB, "install.mjs": faultyInstall });
  const failed = spawnSync(process.execPath, [path.join(repo, "hooks", "refresh-guard.mjs")], {
    env: { ...process.env, HOME: faultHome, USERPROFILE: faultHome, GUARD_SOURCE_DIR: src }, encoding: "utf8",
  });
  check("late child failure returns nonzero", failed.status !== 0);
  check("late child failure restores the entire managed file and settings snapshot", JSON.stringify(snapshot()) === JSON.stringify(before));
  fs.writeFileSync(path.join(src, "install.mjs"), STUB["install.mjs"]);
  writeManifest("good", STUB);
}

if (process.platform !== "win32") {
  const linkedHome = path.join(root, "linked-home");
  const outside = path.join(root, "outside");
  fs.mkdirSync(path.join(linkedHome, ".claude"), { recursive: true });
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(linkedHome, ".claude", "hooks"));
  const linked = spawnSync(process.execPath, [path.join(repo, "hooks", "refresh-guard.mjs")], {
    env: { ...process.env, HOME: linkedHome, USERPROFILE: linkedHome, GUARD_SOURCE_DIR: src }, encoding: "utf8",
  });
  check("a symlinked guard directory is held before any write", linked.status !== 0 && fs.readdirSync(outside).length === 0);
}

// Inject a failure at each ordered boundary. These are disposable homes only; every result must
// name the first failed stage and whether the managed changed set was restored.
{
  const ids = ["INPUT_SCOPE", "OWNER_DISCOVERY", "OWNER_BINDING", "INSTALLED_INSPECTION", "APPROVAL",
    "SOURCE_VERIFY", "STAGE_WRITES", "COMMIT_FILES", "REGISTER_HOOKS", "POST_VERIFY", "RECEIPT_COMMIT", "FINAL_REPORT"];
  for (const [index, id] of ids.entries()) {
    const stageHome = path.join(root, `stage-${id}`);
    fs.mkdirSync(stageHome);
    const result = spawnSync(process.execPath, [path.join(repo, "hooks", "refresh-guard.mjs"), "--diagnostic-json"], {
      env: { ...process.env, HOME: stageHome, USERPROFILE: stageHome, GUARD_SOURCE_DIR: src,
        AIBL_GUARD_TEST_HOME: stageHome, AIBL_GUARD_TEST_FAIL_STAGE: id }, encoding: "utf8",
    });
    let report;
    try { report = JSON.parse(result.stdout); } catch { report = null; }
    check(`${id} reports the exact first failure, prior success and downstream NOT_RUN`,
      result.status !== 0 && report?.firstFailedStage === id
        && report.lastGoodStage === (ids.slice(0, index).filter((stage) => stage !== "APPROVAL").at(-1) ?? null)
        && (index === ids.length - 1 || report.stages[index + 1].status === "NOT_RUN")
        && report.writesCommitted === (id === "FINAL_REPORT")
        && (id === "FINAL_REPORT" || Object.values(report.perClient).every((client) => client.protection !== "healthy"))
        && (index < ids.indexOf("COMMIT_FILES") || id === "FINAL_REPORT" || report.rollback === "RESTORED"));
  }
  const successHome = path.join(root, "stage-success");
  fs.mkdirSync(successHome);
  const success = spawnSync(process.execPath, [path.join(repo, "hooks", "refresh-guard.mjs"), "--diagnostic-json"], {
    env: { ...process.env, HOME: successHome, USERPROFILE: successHome, GUARD_SOURCE_DIR: src }, encoding: "utf8",
  });
  const successReport = JSON.parse(success.stdout);
  check("complete installation reports all executable stages PASS and receipt committed",
    success.status === 0 && successReport.stages.every((stage) => stage.status === (stage.id === "APPROVAL" ? "NOT_APPLICABLE" : "PASS"))
    && successReport.firstFailedStage === null && successReport.lastGoodStage === "FINAL_REPORT"
    && successReport.writesCommitted === true && successReport.rollback === "NOT_NEEDED"
    && successReport.approvalState === "EXTERNAL_AUTHORIZATION_UNVERIFIED"
    && successReport.approvedClients.length === 0);
}

// --- a Windows account folder whose name has a space (student report 09-24-2026) ---
// Codex runs hook commands through PowerShell on Windows. The old bare launcher path was split at
// the space, the hook failed to launch (`hook: PreToolUse Failed`), and Codex ran the tool call
// unguarded. Every other check in this file uses a home path without a space, so none caught it.
if (process.platform === "win32") {
  const spaced = path.join(root, "First Last");
  fs.mkdirSync(spaced, { recursive: true });
  writeManifest("good", STUB);
  const runSpaced = (flags) => spawnSync(process.execPath, [path.join(repo, "hooks", "refresh-guard.mjs"), ...flags], {
    env: { ...process.env, HOME: spaced, USERPROFILE: spaced, GUARD_SOURCE_DIR: src }, encoding: "utf8",
  });
  check("--codex installs under an account folder with a space", runSpaced(["--codex"]).status === 0);
  const spacedHooksPath = path.join(spaced, ".codex", "hooks.json");
  const spacedHooks = JSON.parse(fs.readFileSync(spacedHooksPath, "utf8"));
  const preCommand = spacedHooks.hooks.PreToolUse[0].hooks[0].command;
  const postCommand = spacedHooks.hooks.PostToolUse[0].hooks[0].command;
  for (const [shell, launch] of Object.entries(CODEX_HOOK_SHELLS)) {
    const pre = launch(preCommand, leakPayload);
    if (pre.error?.code === "ENOENT") { console.log(`skip - ${shell} is not installed on this machine`); continue; }
    check(`space in account folder: leak is DENIED through the PreToolUse command under ${shell}`, deniedThrough(pre));
    const post = launch(postCommand, JSON.stringify({ tool_name: "Bash", tool_response: { stdout: "ordinary output" } }));
    check(`space in account folder: the PostToolUse command launches under ${shell}`, post.status === 0);
  }
  // Pin the bug itself, so a future "simplification" back to the bare path fails here.
  const bareLauncher = path.join(spaced, ".codex", "hooks", codexLauncher("codex-secrets-guard")).replaceAll("\\", "/");
  check("the old bare-path form FAILS under Windows PowerShell with a space (the bug this guards against)",
    !deniedThrough(CODEX_HOOK_SHELLS["Windows PowerShell"](bareLauncher, leakPayload)));
  // An install made before the fix is flagged by --check and repaired by --codex.
  const oldShape = structuredClone(spacedHooks);
  oldShape.hooks.PreToolUse[0].hooks[0].command = bareLauncher;
  fs.writeFileSync(spacedHooksPath, JSON.stringify(oldShape, null, 2) + "\n");
  const stale = runSpaced(["--check", "--codex"]);
  check("--check flags the old Windows form and says how to repair it",
    stale.status !== 0 && /old Windows form/.test(stale.stdout + stale.stderr));
  runSpaced(["--codex"]);
  const repaired = JSON.parse(fs.readFileSync(spacedHooksPath, "utf8"));
  check("--codex repairs the old Windows form in place, with exactly one guard hook",
    repaired.hooks.PreToolUse.length === 1 && repaired.hooks.PreToolUse[0].hooks[0].command === preCommand);
  check("after repair, --check --codex is healthy", runSpaced(["--check", "--codex"]).status === 0);
}

check("unpinned error says it is not pinned to a release", /not pinned to a released version/.test(c.stderr));

// Versioned ownership and the exact two-client mixed topology use only disposable homes.
{
  for (const [name, body] of Object.entries(STUB)) fs.writeFileSync(path.join(src, name), body);
  writeManifest("current-fixture", STUB);
  const current = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const priorPath = path.join(repo, "hooks", "secrets-guard.r774.manifest.json");
  const legacyPath = path.join(repo, "hooks", "secrets-guard.legacy.identities.json");
  const savedPrior = fs.readFileSync(priorPath);
  const savedLegacy = fs.readFileSync(legacyPath);
  const prior = { ...current, ref: "prior-fixture" };
  fs.writeFileSync(priorPath, JSON.stringify(prior) + "\n");
  writeManifest("current-fixture", STUB);
  const runHome = (selectedHome, flags = [], extraEnv = {}) => spawnSync(process.execPath,
    [path.join(repo, "hooks", "refresh-guard.mjs"), ...flags], {
      env: { ...process.env, HOME: selectedHome, USERPROFILE: selectedHome, GUARD_SOURCE_DIR: src, ...extraEnv }, encoding: "utf8",
    });
  const receiptAt = (selectedHome) => path.join(selectedHome, ".claude", "hooks", "aibl-installer-guard-receipt.json");
  const setOldMatcher = (selectedHome) => {
    const target = path.join(selectedHome, ".claude", "settings.json");
    const value = JSON.parse(fs.readFileSync(target, "utf8"));
    value.hooks.PreToolUse.find((group) => group.hooks?.some((hook) => hook.command?.includes("secrets-guard.js"))).matcher =
      "Bash|PowerShell|Write|Edit|MultiEdit|NotebookEdit";
    fs.writeFileSync(target, JSON.stringify(value, null, 2) + "\n");
  };
  const priorHome = path.join(root, "prior-receipt");
  fs.mkdirSync(priorHome);
  check("version fixture starts current", runHome(priorHome).status === 0);
  setOldMatcher(priorHome);
  const receipt = JSON.parse(fs.readFileSync(receiptAt(priorHome), "utf8"));
  receipt.manifest = { ref: prior.ref, identity: sha256(normalizeLf(fs.readFileSync(priorPath))) };
  fs.writeFileSync(receiptAt(priorHome), JSON.stringify(receipt, null, 2) + "\n");
  const oldCheck = runHome(priorHome, ["--check", "--json"]);
  const oldReport = JSON.parse(oldCheck.stdout);
  check("valid prior receipt is installer-owned but upgrade-required",
    oldCheck.status !== 0 && oldReport.ownership.status === "installer-upgrade-required"
    && oldReport.onDisk.status === "incomplete" && oldReport.writesAttempted === false);
  const narrowUpgrade = runHome(priorHome, ["--claude", "--diagnostic-json"]);
  check("prior two-client receipt refuses a one-client upgrade without writes", narrowUpgrade.status !== 0
    && JSON.parse(narrowUpgrade.stdout).writesAttempted === false);
  check("approved current upgrade and second application succeed", runHome(priorHome).status === 0
    && runHome(priorHome).status === 0
    && JSON.parse(runHome(priorHome, ["--check", "--json"]).stdout).ownership.status === "installer-managed");

  // The 2026-10-05 release (review 11-17-2026). Every student who installed since 10-05 holds a
  // receipt bound to that manifest's hash, so a guard change must read it as upgrade-required, not
  // invalid. Unlike R-774 it already had the Read matcher, so no matcher is rewound here. Each
  // future release adds its own block like this one.
  const octPath = path.join(repo, "hooks", "secrets-guard.2026-10-05.manifest.json");
  const savedOct = fs.readFileSync(octPath);
  const realOct = JSON.parse(savedOct);
  check("the preserved 2026-10-05 manifest has its own ref, distinct from R-774 and current",
    realOct.ref === "aibl-installer-r774-read-safety-corrections"
    && realOct.ref !== JSON.parse(savedPrior).ref && realOct.ref !== current.ref);
  const oct = { ...current, ref: "release-2026-10-05-fixture" };
  fs.writeFileSync(octPath, JSON.stringify(oct) + "\n");
  writeManifest("current-fixture", STUB);
  const octHome = path.join(root, "receipt-2026-10-05");
  fs.mkdirSync(octHome);
  check("2026-10-05 fixture starts current", runHome(octHome).status === 0);
  const octReceipt = JSON.parse(fs.readFileSync(receiptAt(octHome), "utf8"));
  const writeOctReceipt = (identity) => fs.writeFileSync(receiptAt(octHome), JSON.stringify({
    ...octReceipt, manifest: { ref: oct.ref, identity } }, null, 2) + "\n");
  writeOctReceipt(sha256(normalizeLf(fs.readFileSync(octPath))));
  const octCheck = runHome(octHome, ["--check", "--json"]);
  const octReport = JSON.parse(octCheck.stdout);
  check("2026-10-05 receipt is installer-owned and reads installer-upgrade-required", octCheck.status !== 0
    && octReport.ownership.status === "installer-upgrade-required" && octReport.writesAttempted === false);
  const octPreview = JSON.parse(runHome(octHome, ["--migration-preview", "--json"]).stdout);
  check("2026-10-05 receipt previews as upgrade-required, not ownership invalid",
    /upgrade-required/.test(JSON.stringify(octPreview)) && !/invalid/.test(String(octPreview.ownership))
    && octPreview.writesAttempted === false);
  writeOctReceipt(sha256("not the preserved 2026-10-05 manifest"));
  check("a 2026-10-05 receipt with the wrong manifest identity is invalid, not upgradable",
    JSON.parse(runHome(octHome, ["--check", "--json"]).stdout).ownership.status === "invalid");
  writeOctReceipt(sha256(normalizeLf(fs.readFileSync(octPath))));
  const octUpgrade = runHome(octHome);
  const octAfter = JSON.parse(fs.readFileSync(receiptAt(octHome), "utf8"));
  check("approved 2026-10-05 upgrade succeeds and rewrites the receipt to the current release",
    octUpgrade.status === 0 && octAfter.manifest.ref === current.ref
    && JSON.parse(runHome(octHome, ["--check", "--json"]).stdout).ownership.status === "installer-managed");
  check("second application after the 2026-10-05 upgrade is idempotent", runHome(octHome).status === 0
    && /already current/.test(runHome(octHome).stdout));
  fs.writeFileSync(octPath, savedOct);
  writeManifest("current-fixture", STUB);

  // The 2026-11-17 release (#51). The same pattern with that release's own, different guard bytes: its
  // receipt is the one its installer wrote, not an edited current one, so the upgrade has to replace
  // the guard, and the negative control shows what the preserved manifest is for.
  {
    const novPath = path.join(repo, "hooks", "secrets-guard.2026-11-17.manifest.json");
    const savedNov = fs.readFileSync(novPath);
    const realNov = JSON.parse(savedNov);
    check("the preserved 2026-11-17 manifest has its own ref, distinct from R-774, 2026-10-05 and current",
      realNov.ref === "aibl-installer-2026-11-17-shell-syntax-prefixes"
      && ![JSON.parse(savedPrior).ref, realOct.ref, current.ref].includes(realNov.ref));
    const OUTGOING = { ...STUB, "secrets-guard.js": "#!/usr/bin/env node\n// outgoing 2026-11-17 release\nprocess.exit(0);\n" };
    const useRelease = (ref, bodies) => {
      for (const [name, body] of Object.entries(bodies)) fs.writeFileSync(path.join(src, name), body);
      writeManifest(ref, bodies);
    };
    const novHome = path.join(root, "receipt-2026-11-17");
    fs.mkdirSync(novHome);
    const guardIn = (client) => fs.readFileSync(path.join(novHome, client, "hooks", "secrets-guard.js"), "utf8");
    const statusOf = () => JSON.parse(runHome(novHome, ["--check", "--json"]).stdout);
    const previewOf = () => JSON.parse(runHome(novHome, ["--migration-preview", "--json"]).stdout);
    try {
      useRelease("release-2026-11-17-fixture", OUTGOING);
      const outgoingManifest = fs.readFileSync(manifestPath);
      check("2026-11-17 fixture installs", runHome(novHome).status === 0);
      const novReceipt = JSON.parse(fs.readFileSync(receiptAt(novHome), "utf8"));
      check("the 2026-11-17 receipt names its release and its manifest's hash",
        novReceipt.manifest.ref === "release-2026-11-17-fixture" && novReceipt.manifest.identity === sha256(normalizeLf(outgoingManifest)));

      useRelease("current-fixture", STUB);
      check("without the preserved manifest, a 2026-11-17 receipt is invalid and holds",
        statusOf().ownership.status === "invalid" && previewOf().failureClass === "OWNERSHIP_INVALID"
        && previewOf().writesAttempted === false);

      fs.writeFileSync(novPath, outgoingManifest);
      useRelease("current-fixture", STUB);
      const before = statusOf();
      check("2026-11-17 receipt is installer-owned and reads installer-upgrade-required",
        before.ownership.status === "installer-upgrade-required" && before.writesAttempted === false);
      const novPreview = previewOf();
      check("2026-11-17 receipt previews as upgrade-required, not ownership invalid",
        novPreview.eligibility === "upgrade-required" && novPreview.ownership === "installer-upgrade-required"
        && novPreview.failureClass === "NONE" && novPreview.writesAttempted === false);
      fs.writeFileSync(receiptAt(novHome), JSON.stringify({ ...novReceipt,
        manifest: { ...novReceipt.manifest, identity: sha256("not the preserved 2026-11-17 manifest") } }, null, 2) + "\n");
      const forgedBefore = JSON.stringify(snapshotTree(novHome));
      const forged = runHome(novHome, ["--diagnostic-json"]);
      check("a 2026-11-17 receipt with the wrong manifest identity is invalid, not upgradable, and nothing is written",
        statusOf().ownership.status === "invalid" && forged.status !== 0
        && JSON.parse(forged.stdout).failureClass === "OWNERSHIP_INVALID"
        && JSON.stringify(snapshotTree(novHome)) === forgedBefore);
      fs.writeFileSync(receiptAt(novHome), JSON.stringify(novReceipt, null, 2) + "\n");
      const upgraded = runHome(novHome);
      check("approved 2026-11-17 upgrade replaces the guard for both apps and rewrites the receipt to the current release",
        upgraded.status === 0 && guardIn(".claude") === STUB["secrets-guard.js"] && guardIn(".codex") === STUB["secrets-guard.js"]
        && JSON.parse(fs.readFileSync(receiptAt(novHome), "utf8")).manifest.ref === "current-fixture"
        && statusOf().ownership.status === "installer-managed");
      const again = runHome(novHome);
      check("second application after the 2026-11-17 upgrade is idempotent", again.status === 0 && /already current/.test(again.stdout)
        && guardIn(".claude") === STUB["secrets-guard.js"] && statusOf().ownership.status === "installer-managed");

      // A receipt is matched to its release by ref, so two releases may never share one.
      fs.writeFileSync(novPath, JSON.stringify({ ...JSON.parse(outgoingManifest), ref: "current-fixture" }));
      useRelease("current-fixture", STUB);
      const repeated = previewOf();
      check("a preserved manifest that repeats another release's ref stops before any inspection or write",
        repeated.failureClass === "SOURCE_INTEGRITY" && repeated.writesAttempted === false);
    } finally {
      fs.writeFileSync(novPath, savedNov);
      useRelease("current-fixture", STUB);
    }
  }

  const legacyGuard = Buffer.from("#!/usr/bin/env node\n// synthetic legacy guard\nprocess.exit(0);\n");
  const legacyTripwire = Buffer.from("#!/usr/bin/env node\n// synthetic legacy tripwire\nprocess.exit(0);\n");
  const legacyInstall = Buffer.from("// synthetic legacy install; never executed in migration\n");
  fs.writeFileSync(legacyPath, JSON.stringify({ ref: "legacy-fixture", files: {
    "secrets-guard.js": sha256(legacyGuard), "secrets-tripwire.js": sha256(legacyTripwire),
    "install.mjs": sha256(legacyInstall),
  }, local_files: current.local_files }) + "\n");
  writeManifest("current-fixture", STUB);
  const mixedHome = path.join(root, "recognized-mixed");
  fs.mkdirSync(mixedHome);
  check("mixed fixture starts current", runHome(mixedHome).status === 0);
  fs.rmSync(receiptAt(mixedHome));
  fs.writeFileSync(path.join(mixedHome, ".claude", "hooks", "install.mjs"), legacyInstall);
  for (const [name, bytes] of [["secrets-guard.js", legacyGuard], ["secrets-tripwire.js", legacyTripwire]])
    fs.writeFileSync(path.join(mixedHome, ".codex", "hooks", name), bytes);
  setOldMatcher(mixedHome);
  const preview = runHome(mixedHome, ["--migration-preview", "--json"]);
  const proposal = JSON.parse(preview.stdout);
  check("recognized mixed preview is read-only, anonymous and approval-gated", preview.status === 0
    && proposal.eligibility === "eligible-migration" && proposal.ownership === "recognized-mixed"
    && proposal.writesAttempted === false && !preview.stdout.includes(mixedHome));
  const selected = runHome(mixedHome, ["--claude", "--diagnostic-json"]);
  check("two-client mixed state refuses one-client mutation", selected.status !== 0
    && JSON.parse(selected.stdout).writesAttempted === false);
  const migrated = runHome(mixedHome);
  check("approved synthetic mixed migration commits a current receipt", migrated.status === 0
    && JSON.parse(runHome(mixedHome, ["--check", "--json"]).stdout).ownership.status === "installer-managed");
  const second = runHome(mixedHome);
  check("second mixed migration application is healthy and idempotent", second.status === 0 && /already current/.test(second.stdout));
  fs.rmSync(receiptAt(mixedHome));
  fs.writeFileSync(path.join(mixedHome, ".claude", "hooks", "install.mjs"), legacyInstall);
  for (const [name, bytes] of [["secrets-guard.js", legacyGuard], ["secrets-tripwire.js", legacyTripwire]])
    fs.writeFileSync(path.join(mixedHome, ".codex", "hooks", name), bytes);
  setOldMatcher(mixedHome);
  const snapshot = () => snapshotTree(mixedHome);
  const beforeFault = snapshot();
  const fault = runHome(mixedHome, ["--diagnostic-json"], {
    AIBL_GUARD_TEST_HOME: mixedHome, AIBL_GUARD_TEST_FAIL_STAGE: "REGISTER_HOOKS",
  });
  check("mixed migration registration fault restores files, settings, modes and absent receipt",
    fault.status !== 0 && JSON.parse(fault.stdout).rollback === "RESTORED"
    && JSON.stringify(snapshot()) === JSON.stringify(beforeFault));
  const beforeConcurrent = snapshot();
  const concurrent = runHome(mixedHome, ["--diagnostic-json"], {
    AIBL_GUARD_TEST_HOME: mixedHome, AIBL_GUARD_TEST_CONCURRENT_CHANGE: "1",
  });
  const concurrentAssessment = assessConcurrentChange({ run: concurrent, before: beforeConcurrent, after: snapshot() });
  const concurrentResults = concurrentPredicates(concurrentAssessment);
  for (const [predicate, held] of Object.entries(concurrentResults)) check(`concurrent settings change: ${predicate}`, held);
  check("concurrent settings change stops before installer writes", Object.values(concurrentResults).every(Boolean));
  if (!Object.values(concurrentResults).every(Boolean))
    console.error(`DIAG - concurrent settings change: ${concurrentDiagnostic(concurrentAssessment)}`);

  // Controls for the concurrent-change assertion. They run on synthetic snapshots and reports, with
  // no child process. The path.win32 cases SIMULATE Windows path spelling on this host: they pin the
  // separator defect that made the intentionally changed settings file stay in the preservation
  // comparison on a real Windows runner, and they never substitute for executing on Windows.
  {
    const entry = (id, text, mode = 0o600) => [id, mode, Buffer.from(text).toString("base64")];
    const tree = (overrides = {}) => [
      entry(".claude/settings.json", "{}\n"), entry(".claude/settings.json.backup.secrets-guard", "{}\n"),
      entry(".claude/settings.json2", "{}\n"), entry(".claude/hooks/install.mjs", "install\n", 0o700),
      entry(".codex/hooks/secrets-guard.js", "guard\n", 0o700), entry(".claude/hooks/aibl-installer-guard-receipt.json", "{}\n"),
    ].map((row) => overrides[row[0]] === undefined ? row : overrides[row[0]]).filter((row) => row !== null);
    const goodReport = {
      failureClass: "CONCURRENT_CHANGE", firstFailedStage: "STAGE_WRITES", lastGoodStage: "SOURCE_VERIFY",
      writesAttempted: false, writesCommitted: false,
      stages: STAGE_ORDER.map((id, index) => ({ id, status: index < 6 ? (id === "APPROVAL" ? "NOT_APPLICABLE" : "PASS") : index === 6 ? "FAIL" : "NOT_RUN" })),
    };
    const run = (report = goodReport, status = 1) => ({ status, signal: null, stdout: JSON.stringify(report) });
    const mutated = tree({ ".claude/settings.json": entry(".claude/settings.json", "{}\n\n") });
    const verdict = (assessment) => Object.values(concurrentPredicates(assessment)).every(Boolean);
    const assess = (over = {}) => assessConcurrentChange({ run: run(), before: tree(), after: mutated, ...over });

    check("portable IDs: POSIX and Windows (simulated) spellings give the same ID",
      portableId(path.posix, "/tmp/h", "/tmp/h/.claude/settings.json") === SETTINGS_ID
      && portableId(path.win32, "C:\\tmp\\h", "C:\\tmp\\h\\.claude\\settings.json") === SETTINGS_ID
      && portableId(path.win32, "C:\\tmp\\h", "C:\\tmp\\h\\.claude\\hooks\\install.mjs") === ".claude/hooks/install.mjs");
    check("portable IDs: the real snapshot of a disposable home uses only forward slashes",
      snapshotTree(mixedHome).every(([id]) => !id.includes("\\") && !id.startsWith("/")));
    const winRaw = (rows) => rows.map(([id, ...rest]) => [id.split("/").join("\\"), ...rest]);
    check("defect reproduced (Windows spelling simulated): raw backslash IDs leave the mutated settings file in the comparison",
      !verdict(assessConcurrentChange({ run: run(), before: winRaw(tree()), after: winRaw(mutated) })));
    check("defect fixed (Windows spelling simulated): the same snapshots pass once IDs are portable",
      verdict(assess({ before: tree(), after: mutated })));
    check("passing control: the exact intentional settings mutation and nothing else", verdict(assess()));
    check("exact exclusion: a changed settings backup is not excluded",
      !verdict(assess({ after: tree({ ".claude/settings.json": mutated[0], ".claude/settings.json.backup.secrets-guard": entry(".claude/settings.json.backup.secrets-guard", "x\n") }) }))
      && assess({ after: tree({ ".claude/settings.json": mutated[0], ".claude/settings.json.backup.secrets-guard": entry(".claude/settings.json.backup.secrets-guard", "x\n") }) })
        .unexpectedChangedIds.join() === ".claude/settings.json.backup.secrets-guard");
    check("exact exclusion: a similarly named neighbor changing alone is neither excluded nor mistaken for the mutation", (() => {
      const result = assess({ after: tree({ ".claude/settings.json2": entry(".claude/settings.json2", "{}\n\n") }) });
      return !verdict(result) && !result.mutationObserved && result.unexpectedChangedIds.join() === ".claude/settings.json2";
    })());
    check("an unexpected controlled-file content change still fails",
      assess({ after: tree({ ".claude/settings.json": mutated[0], ".claude/hooks/install.mjs": entry(".claude/hooks/install.mjs", "other\n", 0o700) }) })
        .unexpectedChangedIds.join() === ".claude/hooks/install.mjs");
    check("an unexpected mode-only change still fails",
      assess({ after: tree({ ".claude/settings.json": mutated[0], ".codex/hooks/secrets-guard.js": entry(".codex/hooks/secrets-guard.js", "guard\n", 0o600) }) })
        .unexpectedChangedIds.join() === ".codex/hooks/secrets-guard.js");
    check("a created receipt or a removed controlled file still fails",
      !verdict(assess({ after: tree({ ".claude/settings.json": mutated[0] }).concat([entry(".claude/hooks/new-receipt.json", "{}\n")]) }))
      && !verdict(assess({ after: tree({ ".claude/settings.json": mutated[0], ".codex/hooks/secrets-guard.js": null }) })));
    check("missing fault injection (settings unchanged) cannot earn a pass",
      !verdict(assess({ after: tree() })) && !assess({ after: tree() }).mutationObserved);
    check("a mutation other than exactly one appended LF is not accepted as the seam",
      !assess({ after: tree({ ".claude/settings.json": entry(".claude/settings.json", "{}\nx") }) }).mutationObserved);
    check("the wrong failure class fails", !verdict(assess({ run: run({ ...goodReport, failureClass: "WRITE_FAILED" }) })));
    check("writesAttempted=true fails", !verdict(assess({ run: run({ ...goodReport, writesAttempted: true }) })));
    check("a zero exit, a killed child and unparseable output fail without throwing",
      !verdict(assess({ run: run(goodReport, 0) }))
      && !verdict(assess({ run: { status: null, signal: "SIGTERM", stdout: "" } }))
      && !verdict(assess({ run: { status: 1, signal: null, stdout: "not json" } })));
    check("a wrong first-failed or last-good stage fails",
      !verdict(assess({ run: run({ ...goodReport, firstFailedStage: "COMMIT_FILES" }) }))
      && !verdict(assess({ run: run({ ...goodReport, lastGoodStage: "OWNER_BINDING" }) })));
    check("a downstream stage that is not NOT_RUN fails", !verdict(assess({
      run: run({ ...goodReport, stages: goodReport.stages.map((stage) => stage.id === "COMMIT_FILES" ? { ...stage, status: "PASS" } : stage) }),
    })));
    const hostile = assess({
      run: run({ ...goodReport, failureClass: "C:\\Users\\private\\secret", firstFailedStage: "/home/private/x", lastGoodStage: "token abc" }),
      after: tree({ ".claude/settings.json": entry(".claude/settings.json", "{}\nSECRET-BODY-123\n") }),
    });
    const line = concurrentDiagnostic(hostile);
    check("the diagnostic line is closed metadata only: no body, no snapshot value, no private path",
      !line.includes("SECRET-BODY-123") && !line.includes(Buffer.from("{}\nSECRET-BODY-123\n").toString("base64"))
      && !line.includes("private") && !line.includes("token") && !line.includes(root)
      && /failureClass=UNEXPECTED firstFailedStage=UNEXPECTED lastGoodStage=UNEXPECTED/.test(line));
  }
  fs.writeFileSync(path.join(mixedHome, ".codex", "hooks", "secrets-guard.js"), "unknown synthetic bytes\n");
  const unknown = runHome(mixedHome, ["--migration-preview", "--json"]);
  check("unknown managed bytes stop migration before writes", unknown.status !== 0
    && JSON.parse(unknown.stdout).failureClass === "UNKNOWN_MANAGED_BYTES"
    && JSON.parse(unknown.stdout).firstFailedStage === "OWNER_DISCOVERY"
    && JSON.parse(unknown.stdout).stages.find((stage) => stage.id === "COMMIT_FILES").status === "NOT_RUN"
    && JSON.parse(unknown.stdout).writesAttempted === false);
  const settingsFile = path.join(mixedHome, ".claude", "settings.json");
  const priorSettings = fs.readFileSync(settingsFile);
  fs.writeFileSync(settingsFile, "{malformed synthetic settings");
  const malformedPreview = runHome(mixedHome, ["--migration-preview", "--json"]);
  check("malformed settings produce a body-free preview hold", malformedPreview.status !== 0
    && JSON.parse(malformedPreview.stdout).failureClass === "SETTINGS_INVALID"
    && !malformedPreview.stdout.includes("malformed synthetic settings"));
  fs.writeFileSync(settingsFile, priorSettings);
  fs.writeFileSync(receiptAt(mixedHome), JSON.stringify({ ...receipt,
    manifest: { ref: "forged", identity: "0".repeat(64) } }));
  const forgedPreview = runHome(mixedHome, ["--migration-preview", "--json"]);
  check("forged receipt cannot authorize migration", forgedPreview.status !== 0
    && JSON.parse(forgedPreview.stdout).failureClass === "OWNERSHIP_INVALID"
    && JSON.parse(forgedPreview.stdout).writesAttempted === false);
  const oneHome = path.join(root, "single-client-foreign");
  fs.mkdirSync(path.join(oneHome, ".codex", "hooks"), { recursive: true });
  const foreign = path.join(oneHome, ".codex", "hooks", "secrets-guard.js");
  fs.writeFileSync(foreign, "unrelated synthetic Codex bytes\n");
  const one = runHome(oneHome, ["--claude"]);
  check("Claude-only install preserves unselected Codex managed-name bytes", one.status === 0
    && fs.readFileSync(foreign, "utf8") === "unrelated synthetic Codex bytes\n"
    && !fs.existsSync(path.join(oneHome, ".codex", "hooks.json")));
  if (process.platform !== "win32") {
    const unsafeHome = path.join(root, "preview-symlink");
    const outside = path.join(root, "preview-outside");
    fs.mkdirSync(path.join(unsafeHome, ".claude"), { recursive: true });
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(unsafeHome, ".claude", "hooks"));
    const unsafe = runHome(unsafeHome, ["--migration-preview", "--json"]);
    check("migration preview rejects a symlinked managed target with body-free JSON", unsafe.status !== 0
      && JSON.parse(unsafe.stdout).failureClass === "UNSAFE_TARGET"
      && !unsafe.stdout.includes(unsafeHome));
  }
  const pinnedLegacy = fs.readFileSync(legacyPath);
  fs.appendFileSync(legacyPath, " ");
  const alteredIdentity = runHome(oneHome, ["--migration-preview", "--json"]);
  check("a changed compatibility identity fails its reviewed pin before inspection", alteredIdentity.status !== 0
    && JSON.parse(alteredIdentity.stdout).failureClass === "SOURCE_INTEGRITY"
    && JSON.parse(alteredIdentity.stdout).firstFailedStage === "SOURCE_VERIFY"
    && JSON.parse(alteredIdentity.stdout).stages.find((stage) => stage.id === "OWNER_DISCOVERY").status === "NOT_RUN"
    && JSON.parse(alteredIdentity.stdout).writesAttempted === false);
  fs.writeFileSync(legacyPath, pinnedLegacy);
  fs.writeFileSync(priorPath, savedPrior);
  fs.writeFileSync(legacyPath, savedLegacy);
}

// === Phase W: the two 10-18-2026 field reports, read-only, on every CI platform ===
// One learner reported from Windows 11 and one from macOS. refresh-guard.history.test.mjs proves the
// full approved migration on POSIX; this slice runs the REAL script, pins and identities against the
// exact reviewed fixture bytes on Linux, macOS and Windows CI, preview only (it writes nothing).
{
  const realHooks = path.dirname(REAL_SCRIPT);
  const fx = (set, name) => fs.readFileSync(path.join(realHooks, "fixtures", "reviewed-history", set, `${name}.bytes`));
  const reviewed = (name) => fs.readFileSync(path.join(realHooks, name));
  const fieldHome = (files) => {
    const fieldRoot = fs.mkdtempSync(path.join(root, "field-"));
    for (const [id, bytes] of Object.entries(files)) {
      const target = path.join(fieldRoot, ...id.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes);
    }
    return fieldRoot;
  };
  const preview = (fieldRoot, flags) => {
    const result = spawnSync(process.execPath, [REAL_SCRIPT, "--migration-preview", "--json", ...flags], {
      env: { ...process.env, HOME: fieldRoot, USERPROFILE: fieldRoot }, encoding: "utf8" });
    try { return JSON.parse(result.stdout); } catch { return null; }
  };
  const inspect = (fieldRoot) => {
    const result = spawnSync(process.execPath, [REAL_SCRIPT, "--check", "--json", "--claude", "--codex"], {
      env: { ...process.env, HOME: fieldRoot, USERPROFILE: fieldRoot }, encoding: "utf8" });
    return JSON.parse(result.stdout);
  };
  const supplements = (client) => Object.fromEntries((client === "claude"
    ? ["aws-credential-patterns.mjs", "aws-credential-guard.mjs", "aws-credential-tripwire.mjs"]
    : ["aws-credential-patterns.mjs", "codex-secrets-tripwire.mjs"]).map((name) => [`.${client}/hooks/${name}`, reviewed(name)]));
  // Learner B (Windows 11): agent-native-os secrets-guard-2026-09-02 (#108) on both clients, with the
  // old-form Windows launchers beside it; launchers are regenerated, never ownership evidence.
  const learnerB = fieldHome({
    ".claude/hooks/secrets-guard.js": fx("anos-2026-09-02", "secrets-guard.js"),
    ".claude/hooks/secrets-tripwire.js": fx("legacy", "secrets-tripwire.js"),
    ".claude/hooks/install.mjs": fx("legacy", "install.mjs"),
    ...supplements("claude"),
    ".codex/hooks/secrets-guard.js": fx("anos-2026-09-02", "secrets-guard.js"),
    ".codex/hooks/secrets-tripwire.js": fx("legacy", "secrets-tripwire.js"),
    ".codex/hooks/codex-secrets-guard.mjs": fx("anos-2026-09-02", "codex-secrets-guard.mjs"),
    ...supplements("codex"),
    ".codex/hooks/codex-secrets-guard.cmd": "@echo off\r\nrem synthetic old-form launcher\r\n",
    ".codex/hooks/codex-secrets-tripwire.cmd": "@echo off\r\nrem synthetic old-form launcher\r\n",
  });
  const beforeB = JSON.stringify(snapshotTree(learnerB));
  const bothB = preview(learnerB, ["--claude", "--codex"]);
  check("field B: course-deployed state is an eligible migration for both clients, pending approval",
    bothB?.eligibility === "eligible-migration" && bothB.topology === "course-deployed"
    && JSON.stringify(bothB.topologyClients) === JSON.stringify(["claude", "codex"])
    && bothB.priorState?.ref === "secrets-guard-2026-09-02" && bothB.priorState.agentNativeOsPullRequests.includes(108)
    && bothB.approvalClass === "separate-human-migration-approval" && bothB.nextSafeAction?.approvalRequired === true
    && bothB.writesAttempted === false);
  check("field B: one client alone is still a client-selection hold",
    preview(learnerB, ["--claude"])?.failureClass === "CLIENT_SELECTION_INCOMPLETE");
  check("field B: previews wrote nothing", JSON.stringify(snapshotTree(learnerB)) === beforeB);
  // Field report of 10-28-2026 (macOS): this installer's own 2026-09-24 release (#27) on both
  // clients, receipt-free. Its Claude install.mjs is the legacy bytes, so without the
  // installer-deployed record the rig read as an unreviewed mix and held at OWNER_BINDING.
  const installer0924 = fieldHome({
    ".claude/hooks/secrets-guard.js": fx("installer-2026-09-24", "secrets-guard.js"),
    ".claude/hooks/secrets-tripwire.js": reviewed("secrets-tripwire.js"),
    ".claude/hooks/install.mjs": fx("installer-2026-09-24", "install.mjs"),
    ...supplements("claude"),
    ".codex/hooks/secrets-guard.js": fx("installer-2026-09-24", "secrets-guard.js"),
    ".codex/hooks/secrets-tripwire.js": reviewed("secrets-tripwire.js"),
    ".codex/hooks/codex-secrets-guard.mjs": reviewed("codex-secrets-guard.mjs"),
    ...supplements("codex"),
  });
  const beforeI = JSON.stringify(snapshotTree(installer0924));
  const bothI = preview(installer0924, ["--claude", "--codex"]);
  check("field I: installer-deployed 2026-09-24 state is an eligible migration for both clients, pending approval",
    bothI?.eligibility === "eligible-migration" && bothI.topology === "installer-deployed"
    && JSON.stringify(bothI.topologyClients) === JSON.stringify(["claude", "codex"])
    && bothI.priorState?.ref === "aibl-installer-2026-09-24-secrets-guard-narrow-false-positives"
    && bothI.priorState.sourceRepository === "aibuild-lab/aibl-installer"
    && bothI.priorState.installerCommits.includes("181fa82abdbef8c1b535ad8a5124c14d5a4fa1c3")
    && bothI.priorState.installerPullRequests.includes(27)
    && bothI.approvalClass === "separate-human-migration-approval" && bothI.nextSafeAction?.approvalRequired === true
    && bothI.writesAttempted === false);
  check("field I: one client alone is still a client-selection hold",
    preview(installer0924, ["--claude"])?.failureClass === "CLIENT_SELECTION_INCOMPLETE");
  const status0924 = inspect(installer0924);
  check("2026-09-24: missing settings keep the existing check diagnostic",
    status0924.failureClass === "SETTINGS_INVALID" && status0924.ownership.status === "absent"
    && status0924.nextSafeAction?.action === "review-private-settings");
  check("field I: preview and check are read-only", JSON.stringify(snapshotTree(installer0924)) === beforeI);
  const release0911 = "installer-2026-09-11";
  const fields0911 = {
    ".claude/hooks/secrets-guard.js": fx(release0911, "secrets-guard.js"),
    ".claude/hooks/secrets-tripwire.js": fx("legacy", "secrets-tripwire.js"),
    ".claude/hooks/install.mjs": fx("legacy", "install.mjs"),
    ...supplements("claude"),
    ".codex/hooks/secrets-guard.js": fx(release0911, "secrets-guard.js"),
    ".codex/hooks/secrets-tripwire.js": fx("legacy", "secrets-tripwire.js"),
    ".codex/hooks/codex-secrets-guard.mjs": reviewed("codex-secrets-guard.mjs"),
    ...supplements("codex"),
  };
  const installer0911 = fieldHome(fields0911);
  const before0911 = JSON.stringify(snapshotTree(installer0911));
  const proposal0911 = preview(installer0911, ["--claude", "--codex"]);
  check("2026-09-11: preview names the full installer release and holds it",
    proposal0911?.eligibility === "hold" && proposal0911.ownership === "installer-deployed-hold"
    && proposal0911.failureClass === "MIGRATION_RELEASE_HELD" && proposal0911.firstFailedStage === "OWNER_BINDING"
    && proposal0911.priorState?.ref === "aibl-installer-2026-09-11"
    && proposal0911.priorState.installerCommits.join() === "3e745a8a37c79ddf8f2739140e3ac7097826f6c0"
    && proposal0911.priorState.installerPullRequests.join() === "8"
    && proposal0911.nextSafeAction?.approvalRequired === false && proposal0911.writesCommitted === false);
  const status0911 = inspect(installer0911);
  check("2026-09-11: check gives missing settings precedence over the recognized hold",
    status0911.failureClass === "SETTINGS_INVALID" && status0911.nextSafeAction?.action === "review-private-settings");
  check("2026-09-11: preview and check are read-only",
    proposal0911?.writesAttempted === false && status0911.writesAttempted === false
    && JSON.stringify(snapshotTree(installer0911)) === before0911);
  const disabled0911 = fieldHome({
    ...fields0911,
    ".claude/settings.json": JSON.stringify({ disableAllHooks: true }),
  });
  const beforeDisabled0911 = JSON.stringify(snapshotTree(disabled0911));
  const policy0911 = inspect(disabled0911);
  check("2026-09-11: check gives disabled hooks precedence over the recognized hold",
    policy0911.failureClass === "CLIENT_POLICY_DISABLED" && policy0911.nextSafeAction?.action === "review-hook-policy"
    && policy0911.nextSafeAction.approvalRequired === false && policy0911.writesAttempted === false
    && JSON.stringify(snapshotTree(disabled0911)) === beforeDisabled0911);
  const edited0911 = fieldHome({
    ...fields0911,
    ".claude/hooks/secrets-guard.js": flipFirstByte(fields0911[".claude/hooks/secrets-guard.js"]),
  });
  const beforeEdited0911 = JSON.stringify(snapshotTree(edited0911));
  const rejected0911 = preview(edited0911, ["--claude", "--codex"]);
  check("2026-09-11: a one-byte guard edit holds at owner discovery and offers no approval",
    rejected0911?.eligibility === "hold" && rejected0911.failureClass === "UNKNOWN_MANAGED_BYTES"
    && rejected0911.firstFailedStage === "OWNER_DISCOVERY" && rejected0911.nextSafeAction?.approvalRequired === false
    && rejected0911.writesAttempted === false && JSON.stringify(snapshotTree(edited0911)) === beforeEdited0911);
  // Learner A (macOS): the pinned legacy release on both clients, but a Codex tripwire adapter whose
  // bytes no reviewed source contains. That stays held.
  const learnerA = fieldHome({
    ".claude/hooks/secrets-guard.js": fx("legacy", "secrets-guard.js"),
    ".claude/hooks/secrets-tripwire.js": fx("legacy", "secrets-tripwire.js"),
    ".claude/hooks/install.mjs": fx("legacy", "install.mjs"),
    ...supplements("claude"),
    ".codex/hooks/secrets-guard.js": fx("legacy", "secrets-guard.js"),
    ".codex/hooks/secrets-tripwire.js": fx("legacy", "secrets-tripwire.js"),
    ".codex/hooks/codex-secrets-guard.mjs": reviewed("codex-secrets-guard.mjs"),
    ".codex/hooks/aws-credential-patterns.mjs": reviewed("aws-credential-patterns.mjs"),
    ".codex/hooks/codex-secrets-tripwire.mjs": Buffer.concat([reviewed("codex-secrets-tripwire.mjs"), Buffer.from("// locally changed\n")]),
  });
  const beforeA = JSON.stringify(snapshotTree(learnerA));
  const bothA = preview(learnerA, ["--claude", "--codex"]);
  check("field A: an unproven Codex adapter holds with UNKNOWN_MANAGED_BYTES and offers no approval",
    bothA?.eligibility === "hold" && bothA.failureClass === "UNKNOWN_MANAGED_BYTES" && bothA.firstFailedStage === "OWNER_DISCOVERY"
    && bothA.nextSafeAction?.approvalRequired === false && bothA.writesAttempted === false);
  check("field A: Claude alone is still a client-selection hold",
    preview(learnerA, ["--claude"])?.failureClass === "CLIENT_SELECTION_INCOMPLETE");
  check("field A: previews wrote nothing", JSON.stringify(snapshotTree(learnerA)) === beforeA);
}

// === Phase U: upgrading a real earlier release, by its exact bytes, on every CI platform ===
// The REAL script, manifests and identities over each receipt-bearing release this repository shipped:
// with its receipt, with a forged receipt, and with no receipt at all. Every home is disposable.
{
  const realHooks = path.dirname(REAL_SCRIPT);
  const reviewed = (name) => fs.readFileSync(path.join(realHooks, name));
  const fx = (set, name) => fs.readFileSync(path.join(realHooks, "fixtures", "reviewed-history", set, `${name}.bytes`));
  const currentRef = JSON.parse(reviewed("secrets-guard.manifest.json")).ref;
  const { GUARD_SOURCE_DIR: _unused, ...baseEnv } = process.env;
  const runReal = (target, flags = [], env = {}) => spawnSync(process.execPath, [REAL_SCRIPT, ...flags], {
    env: { ...baseEnv, HOME: target, USERPROFILE: target, ...env }, encoding: "utf8" });
  const json = (result) => { try { return JSON.parse(result.stdout); } catch { return null; } };
  const at = (target, client, name) => path.join(target, `.${client}`, "hooks", name);
  const receiptPath = (target) => at(target, "claude", "aibl-installer-guard-receipt.json");
  const readReceipt = (target) => JSON.parse(fs.readFileSync(receiptPath(target), "utf8"));
  const currentGuards = (target, clients) => clients.every((client) =>
    fs.readFileSync(at(target, client, "secrets-guard.js")).equals(normalizeLf(reviewed("secrets-guard.js"))));
  // A home whose files and registration are exactly what `release` installed, with its receipt.
  const releaseHome = (release, flags = []) => {
    const target = fs.mkdtempSync(path.join(root, "release-"));
    const installedNow = runReal(target, flags);
    if (installedNow.status !== 0) console.error(`[release fixture] ${installedNow.stderr}`);
    const receipt = readReceipt(target);
    for (const client of receipt.clients) {
      fs.writeFileSync(at(target, client, "secrets-guard.js"), fx(release.fixture, "secrets-guard.js"));
      if (client === "claude" && release.ownInstaller)
        fs.writeFileSync(at(target, client, "install.mjs"), fx(release.fixture, "install.mjs"));
    }
    if (release.oldMatcher && receipt.clients.includes("claude")) {
      const settingsFile = path.join(target, ".claude", "settings.json");
      const value = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
      value.hooks.PreToolUse.find((group) => group.hooks?.some((hook) => hook.command?.includes("secrets-guard.js"))).matcher =
        "Bash|PowerShell|Write|Edit|MultiEdit|NotebookEdit";
      fs.writeFileSync(settingsFile, JSON.stringify(value, null, 2) + "\n");
    }
    fs.writeFileSync(receiptPath(target), JSON.stringify({ ...receipt,
      manifest: { ref: release.ref, identity: release.manifestSha256 } }, null, 2) + "\n");
    return target;
  };
  // `ref` and `manifestSha256` are what that release wrote into every student's receipt, so they are
  // spelled out here rather than read back from the preserved file they check.
  const RELEASES = [
    { name: "R-774", ref: "aibl-installer-r774-guard-ownership", manifest: "secrets-guard.r774.manifest.json",
      manifestSha256: "1ffc9d1f2eda511f77139b0b5fabd0b293cc56152a3cb5664c417f6b753879f5",
      fixture: "r774", ownInstaller: true, oldMatcher: true, topology: "r774", label: "prior-no-receipt" },
    { name: "2026-10-05", ref: "aibl-installer-r774-read-safety-corrections", manifest: "secrets-guard.2026-10-05.manifest.json",
      manifestSha256: "8513e5b9a6d1c6e2197e84204719f935aafa2908c1f64a39b92b0742d80990d4",
      fixture: "installer-2026-10-05", topology: "installer-deployed", label: "installer-deployed-no-receipt",
      commit: "1a74e93d748bf99911d8ef02af2ffd3a8ce394e8", pullRequest: 35 },
    { name: "2026-11-17", ref: "aibl-installer-2026-11-17-shell-syntax-prefixes", manifest: "secrets-guard.2026-11-17.manifest.json",
      manifestSha256: "3f400013e5f59eeef774ae3987cf83654cc87f22973f863186cab225e97eb622",
      fixture: "installer-2026-11-17", topology: "installer-deployed", label: "installer-deployed-no-receipt",
      commit: "bddcc150fb69420c80460083be9ecc0847cbb963", pullRequest: 51 },
    { name: "2026-11-23", ref: "aibl-installer-2026-11-23-keychain-reads", manifest: "secrets-guard.2026-11-23.manifest.json",
      manifestSha256: "0b2955f01a077c5eea26bd7def6e06dca048ed3da402a2381f1cd5726a5e4402",
      fixture: "installer-2026-11-23", topology: "installer-deployed", label: "installer-deployed-no-receipt",
      commit: "92018e1369bda94f4f51dc64d44a6a72dbf2457f", pullRequest: 49 },
  ];
  for (const release of RELEASES) {
    const { name } = release;
    const preserved = JSON.parse(reviewed(release.manifest));
    check(`${name}: the preserved manifest is that release's exact manifest, and its guard fixture is that release's guard`,
      sha256(normalizeLf(reviewed(release.manifest))) === release.manifestSha256 && preserved.ref === release.ref
      && sha256(fx(release.fixture, "secrets-guard.js")) === preserved.files["secrets-guard.js"]
      && (release.ownInstaller ? sha256(fx(release.fixture, "install.mjs")) : sha256(normalizeLf(reviewed("install.mjs")))) === preserved.files["install.mjs"]);
    for (const [apps, flags, clients] of [["both apps", [], ["claude", "codex"]], ["Claude only", ["--claude"], ["claude"]], ["Codex only", ["--codex"], ["codex"]]]) {
      const label = `${name}, ${apps}`;
      const owned = releaseHome(release, flags);
      const status = json(runReal(owned, ["--check", "--json", ...flags]));
      const offered = json(runReal(owned, ["--migration-preview", "--json", ...flags]));
      check(`${label}: the receipt reads installer-upgrade-required and previews as upgrade-required`,
        status?.ownership.status === "installer-upgrade-required" && offered?.eligibility === "upgrade-required"
        && offered.failureClass === "NONE" && offered.proposedSource === currentRef && offered.writesAttempted === false);
      const receipt = readReceipt(owned);
      fs.writeFileSync(receiptPath(owned), JSON.stringify({ ...receipt, manifest: { ...receipt.manifest, identity: "0".repeat(64) } }, null, 2) + "\n");
      const beforeForged = JSON.stringify(snapshotTree(owned));
      const forged = runReal(owned, ["--diagnostic-json", ...flags]);
      check(`${label}: a receipt naming this release with the wrong fingerprint stays invalid and nothing is written`,
        json(runReal(owned, ["--check", "--json", ...flags]))?.ownership.status === "invalid"
        && json(runReal(owned, ["--migration-preview", "--json", ...flags]))?.failureClass === "OWNERSHIP_INVALID"
        && forged.status !== 0 && json(forged)?.failureClass === "OWNERSHIP_INVALID"
        && JSON.stringify(snapshotTree(owned)) === beforeForged);
      fs.writeFileSync(receiptPath(owned), JSON.stringify(receipt, null, 2) + "\n");
      const upgrade = runReal(owned, flags);
      check(`${label}: the approved upgrade installs the current guard and receipt`, upgrade.status === 0
        && currentGuards(owned, clients) && readReceipt(owned).manifest.ref === currentRef
        && JSON.stringify(readReceipt(owned).clients) === JSON.stringify(clients)
        && json(runReal(owned, ["--check", "--json", ...flags]))?.ownership.status === "installer-managed");
      const controlled = (target) => JSON.stringify(snapshotTree(target).filter(([id]) =>
        /^\.(claude|codex)\/hooks\//.test(id) || id === ".claude/settings.json" || id === ".codex/hooks.json"));
      const settled = controlled(owned);
      const second = runReal(owned, flags);
      check(`${label}: a second run changes nothing`, second.status === 0 && /already current/.test(second.stdout)
        && controlled(owned) === settled);

      const free = releaseHome(release, flags);
      fs.rmSync(receiptPath(free));
      const beforeFree = JSON.stringify(snapshotTree(free));
      const proposal = json(runReal(free, ["--migration-preview", "--json", ...flags]));
      check(`${label}, no receipt: an eligible migration under one name, pending separate approval, nothing written`,
        proposal?.eligibility === "eligible-migration" && proposal.ownership === release.label && proposal.topology === release.topology
        && JSON.stringify(proposal.topologyClients) === JSON.stringify(clients)
        && (release.commit ? proposal.priorState?.ref === release.ref && proposal.priorState.sourceRepository === "aibuild-lab/aibl-installer"
          && proposal.priorState.installerCommits.join() === release.commit && proposal.priorState.installerPullRequests.join() === String(release.pullRequest)
          : proposal.priorState === undefined)
        && proposal.approvalClass === "separate-human-migration-approval" && proposal.nextSafeAction.approvalRequired === true
        && JSON.stringify(snapshotTree(free)) === beforeFree);
      if (clients.length === 2) check(`${label}, no receipt: one app alone is a client-selection hold`,
        json(runReal(free, ["--migration-preview", "--json", "--claude"]))?.failureClass === "CLIENT_SELECTION_INCOMPLETE");
      const fault = runReal(free, ["--diagnostic-json", ...flags], { AIBL_GUARD_TEST_HOME: free, AIBL_GUARD_TEST_FAIL_STAGE: "REGISTER_HOOKS" });
      check(`${label}, no receipt: a late fault restores every byte and the absent receipt`, fault.status !== 0
        && json(fault)?.rollback === "RESTORED" && JSON.stringify(snapshotTree(free)) === beforeFree);
      const migrated = runReal(free, flags);
      const repeat = runReal(free, flags);
      check(`${label}, no receipt: the approved migration succeeds once and a second run is idempotent`, migrated.status === 0
        && currentGuards(free, clients) && readReceipt(free).manifest.ref === currentRef
        && repeat.status === 0 && /already current/.test(repeat.stdout));
    }
  }

  // Two different releases on the two apps are never one release. The single reviewed exception is the
  // 2026-09-24 Claude files beside a legacy Codex install.
  const pair = (claude, codex, { args = ["--migration-preview", "--json"], seedCurrent = true } = {}) => {
    const target = fs.mkdtempSync(path.join(root, "pair-"));
    if (seedCurrent) {
      runReal(target);
      fs.rmSync(receiptPath(target));
    }
    for (const [client, files] of [["claude", claude], ["codex", codex]]) {
      fs.mkdirSync(path.join(target, `.${client}`, "hooks"), { recursive: true });
      for (const [file, bytes] of Object.entries(files)) fs.writeFileSync(at(target, client, file), bytes);
    }
    const before = JSON.stringify(snapshotTree(target));
    const result = runReal(target, args);
    return { ...json(result), exitStatus: result.status, unchanged: JSON.stringify(snapshotTree(target)) === before };
  };
  const guardOf = (set) => ({ "secrets-guard.js": fx(set, "secrets-guard.js") });
  const legacyCodex = { ...guardOf("legacy"), "secrets-tripwire.js": fx("legacy", "secrets-tripwire.js") };
  const claude0911 = {
    ...guardOf("installer-2026-09-11"),
    "secrets-tripwire.js": legacyCodex["secrets-tripwire.js"],
    "install.mjs": fx("legacy", "install.mjs"),
  };
  const codex0911 = {
    ...guardOf("installer-2026-09-11"),
    "secrets-tripwire.js": legacyCodex["secrets-tripwire.js"],
    "codex-secrets-guard.mjs": reviewed("codex-secrets-guard.mjs"),
  };
  const codex0808 = {
    "secrets-guard.js": normalizeLf(fx("workshop-f3cf6e2-crlf", "secrets-guard.js")),
    "secrets-tripwire.js": legacyCodex["secrets-tripwire.js"],
    "codex-secrets-guard.mjs": fx("anos-2026-08-08", "codex-secrets-guard.mjs"),
  };
  const course0808 = JSON.parse(reviewed("secrets-guard.course-deployed.identities.json")).states
    .find((state) => state.ref === "secrets-guard-2026-08-08");
  check("2026-08-08 Codex fixtures match the course-deployed guard, tripwire and adapter hashes",
    Object.entries(codex0808).every(([name, bytes]) =>
      sha256(bytes) === (course0808.files[name] ?? course0808.local_files[name])));
  const writeFreeHold = (report, failureClass) => report.exitStatus === 1 && report.failureClass === failureClass
    && report.firstFailedStage === "OWNER_BINDING" && report.nextSafeAction?.approvalRequired === false
    && report.writesAttempted === false && report.writesCommitted === false && report.unchanged;
  const topologyHold = (report) => writeFreeHold(report, "MIGRATION_TOPOLOGY_UNRECOGNIZED");
  for (const [claude, codex, flags] of [
    [claude0911, codex0911, []], [claude0911, {}, ["--claude"]], [{}, codex0911, ["--codex"]],
  ]) {
    const label = flags[0] ?? "both clients";
    const proposal = pair(claude, codex, { seedCurrent: false, args: ["--migration-preview", "--json", ...flags] });
    check(`full 2026-09-11 release (${label}): preview names the release and holds with no writes`,
      proposal.eligibility === "hold" && proposal.ownership === "installer-deployed-hold"
      && proposal.priorState?.ref === "aibl-installer-2026-09-11" && writeFreeHold(proposal, "MIGRATION_RELEASE_HELD"));
    const attempt = pair(claude, codex, { seedCurrent: false, args: ["--diagnostic-json", ...flags] });
    check(`full 2026-09-11 release (${label}): install holds with no writes`, writeFreeHold(attempt, "MIGRATION_RELEASE_HELD"));
  }
  const named0911Hold = (report) => report.eligibility === "hold" && report.ownership === "installer-deployed-hold"
    && report.priorState?.ref === "aibl-installer-2026-09-11" && topologyHold(report);
  for (const [label, claude, codex, options] of [
    ["2026-09-11 Claude beside 2026-08-08 Codex", claude0911, codex0808, { seedCurrent: false }],
    ["2026-11-17 Claude beside current Codex", guardOf("installer-2026-11-17"), {}],
    ["current Claude beside 2026-11-17 Codex", {}, guardOf("installer-2026-11-17")],
    ["2026-11-17 Claude beside 2026-10-05 Codex", guardOf("installer-2026-11-17"), guardOf("installer-2026-10-05")],
    ["2026-11-17 Claude beside R-774 Codex", guardOf("installer-2026-11-17"), guardOf("r774")],
    ["2026-11-17 Claude beside legacy Codex", guardOf("installer-2026-11-17"), legacyCodex],
    ["2026-10-05 Claude beside legacy Codex", guardOf("installer-2026-10-05"), legacyCodex],
    ["2026-11-23 Claude beside current Codex", guardOf("installer-2026-11-23"), {}],
    ["current Claude beside 2026-11-23 Codex", {}, guardOf("installer-2026-11-23")],
    ["2026-11-23 Claude beside 2026-11-17 Codex", guardOf("installer-2026-11-23"), guardOf("installer-2026-11-17")],
    ["2026-11-23 Claude beside legacy Codex", guardOf("installer-2026-11-23"), legacyCodex],
    ["current Claude beside legacy Codex", {}, legacyCodex],
  ]) {
    const proposal = pair(claude, codex, options);
    check(`${label}: a hold with nothing written`, options?.seedCurrent === false
      ? named0911Hold(proposal) : proposal.eligibility === "hold" && topologyHold(proposal));
  }
  for (const flags of [["--claude", "--codex"], ["--claude"], ["--codex"]]) {
    const proposal = pair(claude0911, codex0808, { seedCurrent: false, args: ["--migration-preview", "--json", ...flags] });
    check(`2026-09-11 Claude beside 2026-08-08 Codex ${flags.join(" ")}: holds with nothing written`,
      named0911Hold(proposal));
  }
  const plainMixed = pair(claude0911, codex0808, { seedCurrent: false, args: [] });
  check("2026-09-11 Claude beside 2026-08-08 Codex: a plain install exits with nothing written",
    plainMixed.exitStatus === 1 && plainMixed.unchanged);
  const mixedApplication = pair(claude0911, codex0808, { seedCurrent: false, args: ["--diagnostic-json"] });
  check("2026-09-11 Claude beside 2026-08-08 Codex: an install attempt holds without writes", topologyHold(mixedApplication));
  const mixedCheck = pair(claude0911, codex0808, { args: ["--check", "--json"] });
  check("2026-09-11 Claude beside 2026-08-08 Codex: check names the hold with current registration",
    topologyHold(mixedCheck) && mixedCheck.ownership?.status === "installer-deployed-hold"
    && mixedCheck.ownership.priorState?.ref === "aibl-installer-2026-09-11"
    && JSON.stringify(mixedCheck.ownership.clients) === JSON.stringify(["claude"]));
  for (const [client, name] of [
    ["claude", "secrets-guard.js"], ["codex", "secrets-guard.js"], ["codex", "codex-secrets-guard.mjs"],
  ]) {
    const claude = { ...claude0911 };
    const codex = { ...codex0808 };
    const files = client === "claude" ? claude : codex;
    files[name] = flipFirstByte(files[name]);
    const proposal = pair(claude, codex, { seedCurrent: false });
    check(`mixed 2026-09-11/2026-08-08: a one-byte edit to ${client}/${name} holds at owner discovery`,
      proposal.exitStatus === 1 && proposal.eligibility === "hold" && proposal.failureClass === "UNKNOWN_MANAGED_BYTES"
      && proposal.firstFailedStage === "OWNER_DISCOVERY" && proposal.nextSafeAction?.approvalRequired === false
      && proposal.writesAttempted === false && proposal.writesCommitted === false && proposal.unchanged);
  }
  const reviewedMix = pair({ ...guardOf("installer-2026-09-24"), "install.mjs": fx("installer-2026-09-24", "install.mjs") }, legacyCodex);
  check("2026-09-24 Claude beside legacy Codex is still the reviewed recognized-mixed combination",
    reviewedMix.eligibility === "eligible-migration" && reviewedMix.topology === "recognized-mixed" && reviewedMix.unchanged);

  // A guard agent-native-os kept alone in its project folder (June and early July 2026) is a reviewed
  // installation only byte for byte, only in Claude, and only with no other managed file in either app.
  const projectGuards = JSON.parse(reviewed("secrets-guard.project-guard.identities.json")).states;
  const projectSet = (state) => `anos-project-${state.agentNativeOsCommit.slice(0, 7)}`;
  const preview = (...flags) => ({ args: ["--migration-preview", "--json", ...flags], seedCurrent: false });
  for (const state of projectGuards) {
    const lf = fx(projectSet(state), "secrets-guard.js");
    const bytes = state.lineEndings === "crlf" ? Buffer.from(lf.toString("latin1").replace(/\n/g, "\r\n"), "latin1") : lf;
    for (const flags of [["--claude"], []]) {
      const alone = pair({ "secrets-guard.js": bytes }, {}, preview(...flags));
      check(`${state.ref} alone${flags.length ? "" : ", both apps selected"}: an eligible migration, nothing written`,
        alone.exitStatus === 0 && alone.eligibility === "eligible-migration" && alone.topology === "course-deployed"
        && alone.priorState?.ref === state.ref && JSON.stringify(alone.topologyClients) === JSON.stringify(["claude"])
        && alone.nextSafeAction?.approvalRequired === true && alone.unchanged);
    }
  }
  const projectClaude = guardOf(projectSet(projectGuards[0]));
  const stops = (label, claude, codex, flags, failureClass) => {
    const result = pair(claude, codex, preview(...flags));
    check(`project guard ${label} (${flags.join(" ") || "both apps"}): holds as ${failureClass}`, result.exitStatus === 1 && result.eligibility === "hold"
      && result.failureClass === failureClass && result.nextSafeAction?.approvalRequired === false && result.unchanged);
  };
  stops("with one byte edited", { "secrets-guard.js": flipFirstByte(projectClaude["secrets-guard.js"]) }, {}, ["--claude"], "UNKNOWN_MANAGED_BYTES");
  stops("beside a reviewed tripwire and installer", { ...projectClaude, "secrets-tripwire.js": fx("legacy", "secrets-tripwire.js"),
    "install.mjs": fx("legacy", "install.mjs") }, {}, ["--claude"], "MIGRATION_TOPOLOGY_UNRECOGNIZED");
  for (const [label, codex] of Object.entries({
    "beside a legacy Codex release": legacyCodex,
    "beside an R-774 Codex release": { ...guardOf("r774"), "secrets-tripwire.js": reviewed("secrets-tripwire.js") },
    "beside the current Codex release": { "secrets-guard.js": reviewed("secrets-guard.js"), "secrets-tripwire.js": reviewed("secrets-tripwire.js") },
    "beside the held 2026-09-11 Codex release": codex0911,
  })) for (const flags of [[], ["--claude"]]) stops(label, projectClaude, codex, flags, "MIGRATION_TOPOLOGY_UNRECOGNIZED");
  stops("beside a forged receipt", { ...projectClaude, "aibl-installer-guard-receipt.json": Buffer.from(JSON.stringify({
    schemaVersion: 1, owner: "aibl-installer", clients: ["claude"], manifest: { ref: "forged", identity: "0".repeat(64) },
    managedFiles: {}, source: { location: "x" } })) }, {}, ["--claude"], "OWNERSHIP_INVALID");
}

try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }

console.log(`\n${failures.length ? failures.length + " FAILED" : "all refresh-guard checks passed"}`);
process.exit(failures.length ? 1 : 0);
