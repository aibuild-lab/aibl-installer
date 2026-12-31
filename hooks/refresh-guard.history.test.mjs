#!/usr/bin/env node
// op-tripwire: detector-rule
// Receipt-free recovery against ACTUAL reviewed historical bytes (R-774 review corrections F-4, F-6).
// Run: `node hooks/refresh-guard.history.test.mjs`
//
// Every installation here lives in a disposable home under the temp directory and is built from
// the exact legacy and R-774 bytes kept in hooks/fixtures/reviewed-history, whose hashes are
// first checked against the pinned compatibility records. The real refresh-guard.mjs in this
// checkout runs unchanged; nothing touches a real account, client, or credential.

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOOKS = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HOOKS, "refresh-guard.mjs");
const FIXTURES = path.join(HOOKS, "fixtures", "reviewed-history");
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const failures = [];
let checks = 0;
function check(label, ok, detail = "") {
  checks++;
  if (!ok) { failures.push(label); console.error(`FAIL - ${label}${detail ? `\n    ${String(detail).slice(0, 400)}` : ""}`); }
  else console.log(`ok   - ${label}`);
}

// ---- the fixtures are the reviewed bytes, not stand-ins -------------------------------------
const prior = JSON.parse(fs.readFileSync(path.join(HOOKS, "secrets-guard.r774.manifest.json"), "utf8"));
const legacy = JSON.parse(fs.readFileSync(path.join(HOOKS, "secrets-guard.legacy.identities.json"), "utf8"));
const fx = (set, name) => fs.readFileSync(path.join(FIXTURES, set, `${name}.bytes`));
const current = (name) => fs.readFileSync(path.join(HOOKS, name));
for (const name of ["secrets-guard.js", "secrets-tripwire.js", "install.mjs"])
  check(`legacy fixture ${name} is the pinned legacy release`, sha(fx("legacy", name)) === legacy.files[name]);
for (const name of ["secrets-guard.js", "install.mjs"])
  check(`R-774 fixture ${name} is the pinned R-774 release`, sha(fx("r774", name)) === prior.files[name]);
check("the R-774 tripwire is byte-identical to the current tripwire", sha(current("secrets-tripwire.js")) === prior.files["secrets-tripwire.js"]);

// Course-deployed prior states (agent-native-os, before 09-11-2026). The fixtures are the exact bytes
// that repository's refresher installed for secrets-guard-2026-09-02 (agent-native-os #108, f3231373).
const course = JSON.parse(fs.readFileSync(path.join(HOOKS, "secrets-guard.course-deployed.identities.json"), "utf8"));
const courseState = course.states.find((state) => state.agentNativeOsCommit === "f323137327a788bfe639c94052445f6a6ffe4e32");
check("course-deployed fixture secrets-guard.js is the agent-native-os #108 release", sha(fx("anos-2026-09-02", "secrets-guard.js")) === courseState?.files["secrets-guard.js"]);
check("course-deployed fixture codex-secrets-guard.mjs is the agent-native-os #108 adapter",
  sha(fx("anos-2026-09-02", "codex-secrets-guard.mjs")) === courseState?.local_files["codex-secrets-guard.mjs"]);
check("every course-deployed state names its source commit and shares the legacy tripwire and installer",
  course.states.length > 0 && course.states.every((state) => /^[0-9a-f]{40}$/.test(state.agentNativeOsCommit)
    && /^[0-9a-f]{40}$/.test(state.workshopInstallerTagCommit) && state.ref !== legacy.ref
    && state.files["secrets-tripwire.js"] === legacy.files["secrets-tripwire.js"] && state.files["install.mjs"] === legacy.files["install.mjs"]));

// Installer-deployed prior states (this repository's own earlier releases). The fixtures are the exact
// hooks/ bytes at 181fa82 (#27, release aibl-installer-2026-09-24-secrets-guard-narrow-false-positives):
// the R-774 guard and the legacy installer. Its tripwire and adapters equal the current bytes, so they
// are checked against the record directly rather than duplicated as fixtures.
const installer = JSON.parse(fs.readFileSync(path.join(HOOKS, "secrets-guard.installer-deployed.identities.json"), "utf8"));
const installer0911 = installer.states.find((state) => state.ref === "aibl-installer-2026-09-11");
check("the 2026-09-11 guard and shared fixtures match the release hashes",
  sha(fx("installer-2026-09-11", "secrets-guard.js")) === "949cd97762493435466010ada63a5eeba1466530760933d1d2c9082ac882541c"
  && installer0911?.files["secrets-guard.js"] === sha(fx("installer-2026-09-11", "secrets-guard.js"))
  && ["secrets-tripwire.js", "install.mjs"].every((name) => installer0911.files[name] === sha(fx("legacy", name)))
  && Object.entries(installer0911.local_files).every(([name, hash]) => sha(current(name)) === hash));
const installerState = installer.states.find((state) => state.installerCommit === "181fa82abdbef8c1b535ad8a5124c14d5a4fa1c3");
check("installer-deployed fixture secrets-guard.js is the 2026-09-24 release",
  sha(fx("installer-2026-09-24", "secrets-guard.js")) === installerState?.files["secrets-guard.js"]);
check("installer-deployed fixture install.mjs is the 2026-09-24 release",
  sha(fx("installer-2026-09-24", "install.mjs")) === installerState?.files["install.mjs"]);
check("every installer-deployed state names its source commit and is not another registry's ref",
  installer.states.length > 0 && installer.states.every((state) => /^[0-9a-f]{40}$/.test(state.installerCommit)
    && state.ref !== legacy.ref && state.ref !== prior.ref && !course.states.some((s) => s.ref === state.ref)));
check("the 2026-09-24 tripwire and adapters are the current bytes",
  installerState?.files["secrets-tripwire.js"] === sha(current("secrets-tripwire.js"))
  && ["aws-credential-patterns.mjs", "aws-credential-guard.mjs", "aws-credential-tripwire.mjs", "codex-secrets-guard.mjs", "codex-secrets-tripwire.mjs"]
    .every((name) => installerState.local_files[name] === sha(current(name))));

// The two field reports of 10-18-2026, by the SHA-256 each learner posted (no file contents).
// Learner B (Windows 11): every managed file is the agent-native-os secrets-guard-2026-09-02 state.
const LEARNER_B = {
  "secrets-guard.js": "126577de637de687fe58f7fcdc740fc1d0eae7fc3b5e087948692f9eaf1da568",
  "codex-secrets-guard.mjs": "2161dc1eee905fe5dd05b84415fa43967326dafa50a17d2aac2a7823f4b3acc1",
  "secrets-tripwire.js": "8db9436d1230b2b84f06416f84be4d44557454d87dca38fac2fc795f61a658e7",
  "install.mjs": "a28b70a42ee286cae0e916d62a24b4bf6ea7d3e3bc5cd593caada2c6eea40060",
  "codex-secrets-tripwire.mjs": "4816fb7233bf89195babdb00d42ba40006d67acb142383b23638c8aaa065de21",
  "aws-credential-patterns.mjs": "ab56ba1d82f0ac367dfe5542d378490833e540c55baff0f84cb413bae4422699",
  "aws-credential-guard.mjs": "1783032b3246d8323a77738bcc9c9789d2fd49ff59737971df17b294800c5409",
  "aws-credential-tripwire.mjs": "1bea3ccd1c113a1b2846f2d14ecaabe3d79a5bc833f46c37382b445f8bebe657",
};
check("learner B's posted hashes are exactly one agent-native-os state (#108)", Object.entries(LEARNER_B).every(([name, hash]) =>
  (courseState?.files[name] || courseState?.local_files[name]) === hash));
check("learner B's fixtures carry learner B's posted hashes", sha(fx("anos-2026-09-02", "secrets-guard.js")) === LEARNER_B["secrets-guard.js"]
  && sha(fx("anos-2026-09-02", "codex-secrets-guard.mjs")) === LEARNER_B["codex-secrets-guard.mjs"]);
// Learner A (macOS): the pinned legacy release on both clients, except one Codex adapter whose bytes no
// aibuild-lab repository ever contained (every ref and pull request searched 10-18-2026). It stays held.
const LEARNER_A_KNOWN = {
  "secrets-guard.js": "a1f5a937e231282225c88761e6312dd681abdf778e1aa7fd85985bc629efd1c4",
  "secrets-tripwire.js": "8db9436d1230b2b84f06416f84be4d44557454d87dca38fac2fc795f61a658e7",
  "codex-secrets-guard.mjs": "dcabd5c1ad5aa658b85a23234adcd48e2981fe7921e8db0dbec512391dfb6b64",
  "aws-credential-patterns.mjs": "ab56ba1d82f0ac367dfe5542d378490833e540c55baff0f84cb413bae4422699",
};
const LEARNER_A_UNPROVEN_TRIPWIRE = "1570edab2887cc4794f11ff630cbd373c90326dbf3b063e6b74128701010bf51";
check("learner A's other posted hashes are the pinned legacy release", Object.entries(LEARNER_A_KNOWN).every(([name, hash]) =>
  (legacy.files[name] || legacy.local_files[name]) === hash) && sha(fx("legacy", "secrets-guard.js")) === LEARNER_A_KNOWN["secrets-guard.js"]);
// Workshop-installer states (Camp and workshop alumni, 10-30-2026). aibuild-lab/workshop-installer's
// setup put its main branch's three hook files into ~/.claude/hooks. The fixtures are those exact git
// blobs, one folder per record, named by the workshop-installer commit that put them on main.
const workshop = JSON.parse(fs.readFileSync(path.join(HOOKS, "secrets-guard.workshop-installer.identities.json"), "utf8"));
const WORKSHOP_COMMITS = ["00eadf9", "86f9cbc", "d8fdc6b", "9ab6044", "f506b52", "64130d9"];
const workshopLf = workshop.states.filter((state) => state.lineEndings === undefined);
const workshopState = (short) => workshopLf.find((state) => state.workshopInstallerCommit.startsWith(short));
check("the workshop-installer record holds exactly the six LF workshop states no other record names",
  JSON.stringify(workshopLf.map((state) => state.workshopInstallerCommit.slice(0, 7))) === JSON.stringify(WORKSHOP_COMMITS));
for (const short of WORKSHOP_COMMITS) {
  const state = workshopState(short);
  check(`workshop ${short}: record names its full source commit and its own ref`, /^[0-9a-f]{40}$/.test(state?.workshopInstallerCommit || "")
    && state.ref === `workshop-installer-${short}` && Object.keys(state.local_files).length === 0);
  for (const name of ["secrets-guard.js", "secrets-tripwire.js", "install.mjs"])
    check(`workshop ${short}: fixture ${name} is the recorded hash`, sha(fx(`workshop-${short}`, name)) === state?.files[name]);
}
const knownTriples = [legacy, prior, ...course.states].map((source) => JSON.stringify(source.files));
check("no workshop record repeats a state an earlier record already names",
  workshop.states.every((state) => !knownTriples.includes(JSON.stringify(state.files)) && state.ref !== legacy.ref
    && !course.states.some((other) => other.ref === state.ref)));
check("QA's 10-30 finding: the workshop 64130d9 guard is the sha256 QA reported (02fbc66d...)",
  workshopState("64130d9")?.files["secrets-guard.js"].startsWith("02fbc66d"));

// Windows copies of every workshop state (routes walk, 11-02-2026). workshop-installer has no
// .gitattributes, so Git for Windows (core.autocrlf=true by default) checks its hooks out with CRLF and
// the workshop's install.mjs copies them as they are. The -crlf fixtures are the exact bytes of a
// core.autocrlf=true checkout at each commit; each record must be the same content as a reviewed LF
// state at the same commit, with nothing different except a CR before every LF.
const WORKSHOP_MAIN = ["00eadf9", "86f9cbc", "d8fdc6b", "9ab6044", "ef2731e", "30838ee", "f3cf6e2", "6aae7db", "afb284e",
  "f506b52", "9b73e57", "ff0f28b", "64130d9"];
const WORKSHOP_NAMES = ["secrets-guard.js", "secrets-tripwire.js", "install.mjs"];
const workshopCrlf = workshop.states.filter((state) => state.lineEndings === "crlf");
const crlfState = (short) => workshopCrlf.find((state) => state.workshopInstallerCommit.startsWith(short));
const toLf = (buf) => Buffer.from(buf.toString("latin1").replace(/\r\n/g, "\n"), "latin1");
const pureCrlf = (buf) => { const text = buf.toString("latin1"); return /\r\n/.test(text) && !/\r(?!\n)/.test(text) && !/(?<!\r)\n/.test(text); };
check("every workshop record is LF (no lineEndings field) or says crlf, and nothing else",
  workshop.states.every((state) => state.lineEndings === undefined || state.lineEndings === "crlf"));
check("the CRLF records are exactly the thirteen workshop main states, in main order",
  JSON.stringify(workshopCrlf.map((state) => state.workshopInstallerCommit.slice(0, 7))) === JSON.stringify(WORKSHOP_MAIN));
const lfSources = [...workshopLf, ...course.states, legacy];
for (const short of WORKSHOP_MAIN) {
  const state = crlfState(short);
  check(`workshop ${short} CRLF: own ref, full source commit, no adapters`, state?.ref === `workshop-installer-${short}-crlf`
    && /^[0-9a-f]{40}$/.test(state.workshopInstallerCommit) && Object.keys(state.local_files).length === 0);
  const same = lfSources.filter((source) => source.ref === state?.sameContentAs);
  check(`workshop ${short} CRLF: sameContentAs names a reviewed LF record`, same.length > 0, state?.sameContentAs);
  const lf = workshopState(short);
  if (lf) check(`workshop ${short} CRLF: commit, pull request, tag and dates equal its LF record`,
    ["workshopInstallerCommit", "workshopInstallerPullRequest", "workshopInstallerTag", "onMainFrom", "replacedOnMainBy", "replacedOnMainAt"]
      .every((field) => JSON.stringify(lf[field]) === JSON.stringify(state?.[field])) && state.sameContentAs === lf.ref);
  for (const name of WORKSHOP_NAMES) {
    const bytes = fx(`workshop-${short}-crlf`, name);
    check(`workshop ${short} CRLF: fixture ${name} is the recorded hash and pure CRLF`, sha(bytes) === state?.files[name] && pureCrlf(bytes));
    check(`workshop ${short} CRLF: ${name} with LF endings is the reviewed LF hash`,
      same.length > 0 && same.every((source) => source.files[name] === sha(toLf(bytes))) && sha(bytes) !== sha(toLf(bytes)));
    if (lf) check(`workshop ${short} CRLF: ${name} differs from the LF fixture only by line endings`, toLf(bytes).equals(fx(`workshop-${short}`, name)));
  }
}
const lfHashes = new Set([...lfSources, prior].flatMap((source) => [...Object.values(source.files), ...Object.values(source.local_files || {})]));
check("no CRLF record hash is any LF record's hash", workshopCrlf.every((state) => Object.values(state.files).every((hash) => !lfHashes.has(hash))));
check("routes walk 11-02: the Windows copy of the 64130d9 guard is the sha256 the walk reported (9146e6b7...)",
  crlfState("64130d9")?.files["secrets-guard.js"].startsWith("9146e6b7"));

// Project-folder guards (a student's report, 12-31-2026). agent-native-os kept one guard file, alone, in
// its own .claude/hooks in June and early July 2026, and some students have that copy in ~/.claude/hooks.
// The fixtures are the exact git blobs; the CRLF records are the same bytes with a CR before every LF.
const project = JSON.parse(fs.readFileSync(path.join(HOOKS, "secrets-guard.project-guard.identities.json"), "utf8"));
const PROJECT_COMMITS = ["0461546", "d5affeb", "1e94415", "38f17c2"];
const PROJECT_SHORTS = [...PROJECT_COMMITS, ...PROJECT_COMMITS.map((short) => `${short}-crlf`)];
const projectState = (short) => project.states.find((state) => state.ref === `agent-native-os-project-${short}`);
const projectBytes = (short) => {
  const lf = fx(`anos-project-${short.replace("-crlf", "")}`, "secrets-guard.js");
  return short.endsWith("-crlf") ? Buffer.from(lf.toString("latin1").replace(/\n/g, "\r\n"), "latin1") : lf;
};
check("the project-guard record holds exactly the four states and their CRLF copies, in main order",
  JSON.stringify(project.states.map((state) => state.ref)) === JSON.stringify(PROJECT_SHORTS.map((short) => `agent-native-os-project-${short}`)));
for (const short of PROJECT_SHORTS) {
  const state = projectState(short);
  const bytes = projectBytes(short);
  check(`project guard ${short}: names its source commit and the guard alone`, /^[0-9a-f]{40}$/.test(state?.agentNativeOsCommit || "")
    && state.agentNativeOsCommit.startsWith(short.slice(0, 7)) && Object.keys(state.files).join() === "secrets-guard.js" && Object.keys(state.local_files).length === 0);
  check(`project guard ${short}: fixture is the recorded hash`, sha(bytes) === state?.files["secrets-guard.js"]);
  if (short.endsWith("-crlf")) check(`project guard ${short}: only line endings differ from its LF record`,
    state?.lineEndings === "crlf" && state.sameContentAs === `agent-native-os-project-${short.slice(0, 7)}` && pureCrlf(bytes)
    && ["agentNativeOsCommit", "agentNativeOsPullRequest", "sourceBlob", "onMainFrom", "replacedOnMainBy", "replacedOnMainAt"]
      .every((field) => JSON.stringify(state[field]) === JSON.stringify(projectState(short.slice(0, 7))?.[field])));
  else check(`project guard ${short}: fixture is the recorded git blob`,
    crypto.createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex") === state?.sourceBlob);
}
check("no project-guard hash is named by an earlier record", project.states.every((state) =>
  !JSON.stringify([prior, legacy, course, workshop, installer]).includes(state.files["secrets-guard.js"])));
check("the 12-31 report's posted hash is the 06-03 project guard",
  projectState("0461546")?.files["secrets-guard.js"] === "46cbe78791d4e4e0b2c8178d60dcf950dd6e2211b9a8663af3d8e6cfb5b664ae");

const pinnedEverywhere = JSON.stringify([prior, legacy, course, workshop, project,
  JSON.parse(fs.readFileSync(path.join(HOOKS, "secrets-guard.manifest.json"), "utf8"))]);
check("learner A's unproven Codex tripwire hash is pinned by no identity", !pinnedEverywhere.includes(LEARNER_A_UNPROVEN_TRIPWIRE));

// ---- harness ---------------------------------------------------------------------------------
// Not realpath'd: the gated test seams compare the home with os.tmpdir() as the child sees it.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-history-"));
let counter = 0;
const newHome = () => { const home = path.join(root, `home-${++counter}`); fs.mkdirSync(home); return home; };
const run = (home, args = [], env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], {
  env: { ...process.env, HOME: home, USERPROFILE: home, ...env }, encoding: "utf8",
});
const json = (result) => { try { return JSON.parse(result.stdout); } catch { return null; } };
const paths = (home) => ({
  claudeHooks: path.join(home, ".claude", "hooks"), codexHooks: path.join(home, ".codex", "hooks"),
  settings: path.join(home, ".claude", "settings.json"), codexJson: path.join(home, ".codex", "hooks.json"),
  receipt: path.join(home, ".claude", "hooks", "aibl-installer-guard-receipt.json"),
});
function snapshot(home) {
  const entries = [];
  const walk = (directory) => {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, item.name);
      if (item.isDirectory()) walk(target);
      else if (item.isSymbolicLink()) entries.push([path.relative(home, target), "link", fs.readlinkSync(target)]);
      else entries.push([path.relative(home, target), fs.statSync(target).mode & 0o777, sha(fs.readFileSync(target))]);
    }
  };
  walk(home);
  return JSON.stringify(entries.sort((a, b) => a[0].localeCompare(b[0])));
}
const put = (file, bytes) => { fs.writeFileSync(file, bytes); fs.chmodSync(file, 0o700); };
const OLD_MATCHER = "Bash|PowerShell|Write|Edit|MultiEdit|NotebookEdit";
function useOldMatcher(home) {
  const target = paths(home).settings;
  const value = JSON.parse(fs.readFileSync(target, "utf8"));
  value.hooks.PreToolUse.find((group) => group.hooks?.some((hook) => hook.command?.includes("secrets-guard.js"))).matcher = OLD_MATCHER;
  fs.writeFileSync(target, JSON.stringify(value, null, 2) + "\n");
}
// Unrelated configuration that every migration must leave exactly as it found it.
function addUnrelated(home) {
  const p = paths(home);
  if (fs.existsSync(p.settings)) {
    const settings = JSON.parse(fs.readFileSync(p.settings, "utf8"));
    settings.unrelatedKey = { keep: true };
    settings.permissions = { ...(settings.permissions || {}), allow: [...(settings.permissions?.allow || []), "Bash(ls:*)"] };
    (settings.hooks.PreToolUse ||= []).push({ matcher: "Edit", hooks: [{ type: "command", command: "echo unrelated" }] });
    fs.writeFileSync(p.settings, JSON.stringify(settings, null, 2) + "\n");
  }
  if (fs.existsSync(p.codexJson)) {
    const codex = JSON.parse(fs.readFileSync(p.codexJson, "utf8"));
    codex.unrelatedCodexKey = ["keep"];
    fs.writeFileSync(p.codexJson, JSON.stringify(codex, null, 2) + "\n");
  }
  fs.mkdirSync(path.join(home, "project", ".claude"), { recursive: true });
  fs.writeFileSync(path.join(home, "project", ".claude", "settings.json"), '{"projectOnly":true}\n');
  fs.writeFileSync(path.join(home, "project", "CLAUDE.md"), "project instructions\n");
}
function unrelatedPreserved(home) {
  const p = paths(home);
  const settings = JSON.parse(fs.readFileSync(p.settings, "utf8"));
  const codex = fs.existsSync(p.codexJson) ? JSON.parse(fs.readFileSync(p.codexJson, "utf8")) : null;
  return settings.unrelatedKey?.keep === true && settings.permissions.allow.includes("Bash(ls:*)")
    && settings.hooks.PreToolUse.some((group) => group.matcher === "Edit" && group.hooks?.[0]?.command === "echo unrelated")
    && (!codex || codex.unrelatedCodexKey?.[0] === "keep")
    && fs.readFileSync(path.join(home, "project", ".claude", "settings.json"), "utf8") === '{"projectOnly":true}\n'
    && fs.readFileSync(path.join(home, "project", "CLAUDE.md"), "utf8") === "project instructions\n";
}

// Build a receipt-free installation of an exact reviewed topology on top of a current install.
const TOPOLOGIES = {
  // T1: both clients on the pinned legacy release
  "legacy-two": { flags: [], build(home) {
    const p = paths(home);
    for (const name of ["secrets-guard.js", "secrets-tripwire.js", "install.mjs"]) put(path.join(p.claudeHooks, name), fx("legacy", name));
    for (const name of ["secrets-guard.js", "secrets-tripwire.js"]) put(path.join(p.codexHooks, name), fx("legacy", name));
    useOldMatcher(home);
  } },
  // T2: both clients on the R-774 files, ownership receipt absent
  "prior-two": { flags: [], build(home) {
    const p = paths(home);
    for (const name of ["secrets-guard.js", "install.mjs"]) put(path.join(p.claudeHooks, name), fx("r774", name));
    put(path.join(p.codexHooks, "secrets-guard.js"), fx("r774", "secrets-guard.js"));
    useOldMatcher(home);
  } },
  // T3: current bytes with a damaged Claude registration and no receipt
  "current-damaged": { flags: [], build(home) {
    // remove only the guard's own registrations; unrelated hooks stay
    const settings = JSON.parse(fs.readFileSync(paths(home).settings, "utf8"));
    for (const event of Object.keys(settings.hooks)) {
      settings.hooks[event] = settings.hooks[event].filter((group) => !group.hooks?.some((hook) =>
        /secrets-(?:guard|tripwire)|aws-credential/.test(hook.command || "")));
      if (settings.hooks[event].length === 0) delete settings.hooks[event];
    }
    fs.writeFileSync(paths(home).settings, JSON.stringify(settings, null, 2) + "\n");
  } },
  // T4: a legacy Claude-only installation
  "legacy-claude": { flags: ["--claude"], build(home) {
    const p = paths(home);
    for (const name of ["secrets-guard.js", "secrets-tripwire.js", "install.mjs"]) put(path.join(p.claudeHooks, name), fx("legacy", name));
    useOldMatcher(home);
  } },
  // the topology reported from a real learner device
  "recognized-mixed": { flags: [], build(home) {
    const p = paths(home);
    put(path.join(p.claudeHooks, "secrets-guard.js"), fx("r774", "secrets-guard.js"));
    put(path.join(p.claudeHooks, "install.mjs"), fx("legacy", "install.mjs"));
    for (const name of ["secrets-guard.js", "secrets-tripwire.js"]) put(path.join(p.codexHooks, name), fx("legacy", name));
    useOldMatcher(home);
  } },
  // learner B (10-18-2026): both clients exactly as agent-native-os #108 installed them
  "course-deployed-two": { flags: [], build(home) {
    const p = paths(home);
    put(path.join(p.claudeHooks, "secrets-guard.js"), fx("anos-2026-09-02", "secrets-guard.js"));
    for (const name of ["secrets-tripwire.js", "install.mjs"]) put(path.join(p.claudeHooks, name), fx("legacy", name));
    put(path.join(p.codexHooks, "secrets-guard.js"), fx("anos-2026-09-02", "secrets-guard.js"));
    put(path.join(p.codexHooks, "secrets-tripwire.js"), fx("legacy", "secrets-tripwire.js"));
    put(path.join(p.codexHooks, "codex-secrets-guard.mjs"), fx("anos-2026-09-02", "codex-secrets-guard.mjs"));
    useOldMatcher(home);
  } },
  // the same release on a Claude-only machine
  "course-deployed-claude": { flags: ["--claude"], build(home) {
    const p = paths(home);
    put(path.join(p.claudeHooks, "secrets-guard.js"), fx("anos-2026-09-02", "secrets-guard.js"));
    for (const name of ["secrets-tripwire.js", "install.mjs"]) put(path.join(p.claudeHooks, name), fx("legacy", name));
    useOldMatcher(home);
  } },
  "installer-2026-09-11-two": { flags: [], build(home) {
    buildInstaller0911(home, ["claude", "codex"]);
  } },
  "installer-2026-09-11-claude": { flags: ["--claude"], build(home) {
    buildInstaller0911(home, ["claude"]);
  } },
  "installer-2026-09-11-codex": { flags: ["--codex"], build(home) {
    buildInstaller0911(home, ["codex"]);
  } },
  // this repository's own 2026-09-24 release (#27) on both clients, receipt-free (the 10-28-2026
  // field report): the R-774 guard and the legacy installer over the current tripwire and adapters
  "installer-2026-09-24-two": { flags: [], build(home) {
    const p = paths(home);
    put(path.join(p.claudeHooks, "secrets-guard.js"), fx("installer-2026-09-24", "secrets-guard.js"));
    put(path.join(p.claudeHooks, "install.mjs"), fx("installer-2026-09-24", "install.mjs"));
    put(path.join(p.codexHooks, "secrets-guard.js"), fx("installer-2026-09-24", "secrets-guard.js"));
    useOldMatcher(home);
  } },
  // the same release on a Claude-only machine
  "installer-2026-09-24-claude": { flags: ["--claude"], build(home) {
    const p = paths(home);
    put(path.join(p.claudeHooks, "secrets-guard.js"), fx("installer-2026-09-24", "secrets-guard.js"));
    put(path.join(p.claudeHooks, "install.mjs"), fx("installer-2026-09-24", "install.mjs"));
    useOldMatcher(home);
  } },
};
function buildInstaller0911(home, clients) {
  const p = paths(home);
  for (const client of clients) {
    const directory = p[`${client}Hooks`];
    put(path.join(directory, "secrets-guard.js"), fx("installer-2026-09-11", "secrets-guard.js"));
    put(path.join(directory, "secrets-tripwire.js"), fx("legacy", "secrets-tripwire.js"));
  }
  if (clients.includes("claude")) {
    put(path.join(p.claudeHooks, "install.mjs"), fx("legacy", "install.mjs"));
    useOldMatcher(home);
  }
}
// Camp and workshop alumni: built the way the workshop installer's setup did it, on a home this
// installer never touched. The three files of one workshop state go into ~/.claude/hooks and that
// state's own install.mjs registers them (Claude only; the workshop installer never set up Codex).
function workshopBuild(folder) {
  return (home) => {
    const p = paths(home);
    fs.mkdirSync(p.claudeHooks, { recursive: true });
    for (const name of ["secrets-guard.js", "secrets-tripwire.js", "install.mjs"]) put(path.join(p.claudeHooks, name), fx(folder, name));
    const registered = spawnSync(process.execPath, [path.join(p.claudeHooks, "install.mjs")], {
      env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8" });
    if (registered.status !== 0) throw new Error(`${folder} install failed: ${registered.stderr}`);
  };
}
for (const short of WORKSHOP_COMMITS)
  TOPOLOGIES[`workshop-${short}-claude`] = { flags: ["--claude"], fresh: true, build: workshopBuild(`workshop-${short}`) };
// The Windows copy of every workshop main state, registered by its own CRLF install.mjs.
for (const short of WORKSHOP_MAIN)
  TOPOLOGIES[`workshop-${short}-crlf-claude`] = { flags: ["--claude"], fresh: true, build: workshopBuild(`workshop-${short}-crlf`) };
// The project guard alone in ~/.claude/hooks, registered by hand (Claude only, no other managed file).
const PROJECT_COMMAND = "node ~/.claude/hooks/secrets-guard.js";
function projectBuild(short, command = PROJECT_COMMAND) {
  return (home) => {
    const p = paths(home);
    fs.mkdirSync(p.claudeHooks, { recursive: true });
    put(path.join(p.claudeHooks, "secrets-guard.js"), projectBytes(short));
    fs.writeFileSync(p.settings, JSON.stringify({ hooks: { PreToolUse: [
      { matcher: "Bash|PowerShell", hooks: [{ type: "command", command }] }] } }, null, 2) + "\n");
  };
}
for (const short of PROJECT_SHORTS)
  TOPOLOGIES[`project-${short}-claude`] = { flags: ["--claude"], fresh: true, build: projectBuild(short) };
// the registration agent-native-os itself used, copied into the user's settings
TOPOLOGIES["project-0461546-project-dir-claude"] = { flags: ["--claude"], fresh: true,
  build: projectBuild("0461546", 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/secrets-guard.js"') };
function receiptFreeHome(name) {
  const home = newHome();
  const { flags, build, fresh } = TOPOLOGIES[name];
  if (fresh) {
    build(home);
    addUnrelated(home);
    return home;
  }
  const installed = run(home, flags);
  if (installed.status !== 0) throw new Error(`fixture install failed: ${installed.stderr}`);
  addUnrelated(home);
  fs.rmSync(paths(home).receipt);
  build(home);
  return home;
}
const noStrayHome = (result, home) => !(result.stdout + result.stderr).includes(home);

// ---- reviewed topologies: preview -> approval -> apply -> idempotence -> OS-visible health ----
const EXPECTED = {
  "legacy-two": { topology: "legacy", clients: ["claude", "codex"] },
  "prior-two": { topology: "r774", clients: ["claude", "codex"] },
  "current-damaged": { topology: "current", clients: ["claude", "codex"] },
  "legacy-claude": { topology: "legacy", clients: ["claude"] },
  "recognized-mixed": { topology: "recognized-mixed", clients: ["claude", "codex"] },
  "course-deployed-two": { topology: "course-deployed", clients: ["claude", "codex"], priorRef: "secrets-guard-2026-09-02" },
  "course-deployed-claude": { topology: "course-deployed", clients: ["claude"], priorRef: "secrets-guard-2026-09-02" },
  "installer-2026-09-24-two": { topology: "installer-deployed", clients: ["claude", "codex"], priorRef: "aibl-installer-2026-09-24-secrets-guard-narrow-false-positives",
    installerCommit: "181fa82abdbef8c1b535ad8a5124c14d5a4fa1c3", installerPullRequest: 27 },
  "installer-2026-09-24-claude": { topology: "installer-deployed", clients: ["claude"], priorRef: "aibl-installer-2026-09-24-secrets-guard-narrow-false-positives",
    installerCommit: "181fa82abdbef8c1b535ad8a5124c14d5a4fa1c3", installerPullRequest: 27 },
};
for (const short of WORKSHOP_COMMITS)
  EXPECTED[`workshop-${short}-claude`] = { topology: "course-deployed", clients: ["claude"], priorRef: `workshop-installer-${short}`,
    workshopCommit: workshopState(short)?.workshopInstallerCommit, workshopPullRequest: workshopState(short)?.workshopInstallerPullRequest };
for (const short of WORKSHOP_MAIN)
  EXPECTED[`workshop-${short}-crlf-claude`] = { topology: "course-deployed", clients: ["claude"], priorRef: `workshop-installer-${short}-crlf`,
    workshopCommit: crlfState(short)?.workshopInstallerCommit, workshopPullRequest: crlfState(short)?.workshopInstallerPullRequest };
for (const name of Object.keys(TOPOLOGIES).filter((key) => key.startsWith("project-"))) {
  const state = projectState(name.replace(/^project-/, "").replace(/(-project-dir)?-claude$/, ""));
  EXPECTED[name] = { topology: "course-deployed", clients: ["claude"], priorRef: state?.ref,
    projectCommit: state?.agentNativeOsCommit, projectPullRequest: state?.agentNativeOsPullRequest };
}
const priorStateMatches = (want, priorState) => want.projectCommit
  ? priorState?.ref === want.priorRef && priorState.sourceRepository === "aibuild-lab/agent-native-os"
    && JSON.stringify(priorState.agentNativeOsCommits) === JSON.stringify([want.projectCommit])
    && JSON.stringify(priorState.agentNativeOsPullRequests) === JSON.stringify(want.projectPullRequest ? [want.projectPullRequest] : [])
  : want.installerCommit
  ? priorState?.ref === want.priorRef && priorState.sourceRepository === "aibuild-lab/aibl-installer"
    && JSON.stringify(priorState.installerCommits) === JSON.stringify([want.installerCommit])
    && JSON.stringify(priorState.installerPullRequests) === JSON.stringify([want.installerPullRequest])
    && priorState.agentNativeOsCommits === undefined && priorState.workshopInstallerCommits === undefined
  : want.workshopCommit
  ? priorState?.ref === want.priorRef && priorState.sourceRepository === "aibuild-lab/workshop-installer"
    && JSON.stringify(priorState.workshopInstallerCommits) === JSON.stringify([want.workshopCommit])
    && JSON.stringify(priorState.workshopInstallerPullRequests) === JSON.stringify([want.workshopPullRequest])
    && priorState.agentNativeOsCommits === undefined
  : priorState?.ref === want.priorRef && priorState.sourceRepository === "aibuild-lab/agent-native-os"
    && priorState.agentNativeOsCommits.includes("f323137327a788bfe639c94052445f6a6ffe4e32")
    && priorState.agentNativeOsPullRequests.includes(108);
const held0911 = { priorRef: "aibl-installer-2026-09-11",
  installerCommit: "3e745a8a37c79ddf8f2739140e3ac7097826f6c0", installerPullRequest: 8 };
for (const name of ["installer-2026-09-11-two", "installer-2026-09-11-claude", "installer-2026-09-11-codex"]) {
  const flags = TOPOLOGIES[name].flags;
  const home = receiptFreeHome(name);
  const before = snapshot(home);
  const heldWithoutWrites = (report) => report?.failureClass === "MIGRATION_RELEASE_HELD"
    && report.firstFailedStage === "OWNER_BINDING" && report.nextSafeAction?.approvalRequired === false
    && report.writesAttempted === false && report.writesCommitted === false && snapshot(home) === before;
  const preview = run(home, ["--migration-preview", "--json", ...flags]);
  const proposal = json(preview);
  check(`${name}: preview recognizes the release and holds with no writes`,
    preview.status === 1 && proposal?.eligibility === "hold" && proposal.ownership === "installer-deployed-hold"
    && priorStateMatches(held0911, proposal.priorState) && heldWithoutWrites(proposal), preview.stdout);
  const inspected = run(home, ["--check", "--json", ...flags]);
  const report = json(inspected);
  check(`${name}: check names the hold in place of a generic registration or byte error`,
    inspected.status === 1 && report?.ownership.status === "installer-deployed-hold"
    && priorStateMatches(held0911, report.ownership.priorState) && heldWithoutWrites(report), inspected.stdout);
  const diagnosed = run(home, ["--diagnostic-json", ...flags]);
  check(`${name}: the install gate holds before any writes`,
    diagnosed.status === 1 && heldWithoutWrites(json(diagnosed)), diagnosed.stdout);
  const plain = run(home, flags);
  check(`${name}: a plain install exits with nothing written`, plain.status === 1 && snapshot(home) === before);
}
for (const [name, want] of Object.entries(EXPECTED)) {
  const flags = TOPOLOGIES[name].flags;
  const home = receiptFreeHome(name);
  const before = snapshot(home);
  const preview = run(home, ["--migration-preview", "--json", ...flags]);
  const proposal = json(preview);
  check(`${name}: read-only preview proposes an eligible migration`, preview.status === 0 && proposal?.eligibility === "eligible-migration"
    && proposal.topology === want.topology && JSON.stringify(proposal.topologyClients) === JSON.stringify(want.clients)
    && proposal.writesAttempted === false && proposal.verified === false && proposal.failureClass === "NONE", preview.stdout);
  check(`${name}: preview names a separate approval and is not healthy`, proposal?.approvalClass === "separate-human-migration-approval"
    && proposal.nextSafeAction.action === "seek-separate-approval" && proposal.nextSafeAction.approvalRequired === true
    && proposal.stages.find((stage) => stage.id === "COMMIT_FILES").status === "NOT_RUN");
  check(`${name}: preview wrote nothing and leaked no path`, snapshot(home) === before && noStrayHome(preview, home));
  check(`${name}: preview names the attributed prior state only for a deployed-history installation`, want.priorRef
    ? priorStateMatches(want, proposal?.priorState)
    : proposal?.priorState === undefined, JSON.stringify(proposal?.priorState));
  const readOnly = run(home, ["--check", "--json", ...flags]);
  check(`${name}: read-only check is not healthy before migration`, readOnly.status !== 0 && snapshot(home) === before);
  if (want.topology === "installer-deployed") {
    const report = json(readOnly);
    check(`${name}: check retains the existing registration diagnostic`,
      report?.failureClass === "REGISTRATION_INVALID" && report.ownership.status === "absent"
      && report.nextSafeAction?.action === "run-approved-installer-repair");
  }

  // rollback: a late registration fault restores every byte, mode and the absent receipt
  const fault = run(home, ["--diagnostic-json", ...flags], { AIBL_GUARD_TEST_HOME: home, AIBL_GUARD_TEST_FAIL_STAGE: "REGISTER_HOOKS" });
  check(`${name}: injected late fault restores exact prior files, settings, modes and receipt state`,
    fault.status !== 0 && json(fault)?.rollback === "RESTORED" && snapshot(home) === before, fault.stdout);
  // honest recovery failure: when restoration itself fails the report says so and asks for manual recovery
  const unrecoverable = run(home, ["--diagnostic-json", ...flags], {
    AIBL_GUARD_TEST_HOME: home, AIBL_GUARD_TEST_FAIL_STAGE: "REGISTER_HOOKS", AIBL_GUARD_TEST_FAIL_ROLLBACK: "1" });
  const failedReport = json(unrecoverable);
  check(`${name}: a failed rollback is reported as FAILED with manual recovery`, unrecoverable.status !== 0
    && failedReport?.rollback === "FAILED" && failedReport.nextSafeAction.action === "manual-recovery", unrecoverable.stdout);
  fs.rmSync(home, { recursive: true, force: true });

  const approved = receiptFreeHome(name);
  const beforeApply = snapshot(approved);
  const concurrent = run(approved, ["--diagnostic-json", ...flags], { AIBL_GUARD_TEST_HOME: approved, AIBL_GUARD_TEST_CONCURRENT_CHANGE: "1" });
  const concurrentReport = json(concurrent);
  check(`${name}: concurrent mutation holds before any installer write with a preview-first remedy`, concurrent.status !== 0
    && concurrentReport?.failureClass === "CONCURRENT_CHANGE" && concurrentReport.writesAttempted === false
    && concurrentReport.nextSafeAction.action === "rerun-migration-preview" && concurrentReport.nextSafeAction.approvalRequired === false);
  // the seam only appended a newline to settings; put the home back to its exact earlier bytes
  fs.writeFileSync(paths(approved).settings, fs.readFileSync(paths(approved).settings, "utf8").replace(/\n\n$/, "\n"));
  check(`${name}: nothing but the simulated settings edit changed`, snapshot(approved) === beforeApply);

  const applied = run(approved, flags);
  check(`${name}: approved application succeeds`, applied.status === 0, applied.stderr || applied.stdout);
  const after = json(run(approved, ["--check", "--json", ...flags]));
  check(`${name}: installer inspection is healthy and installer-managed`, after?.ownership?.status === "installer-managed"
    && after.onDisk.status === "healthy" && after.failureClass === "NONE");
  check(`${name}: receipt committed only after verification, mode 0600`, fs.existsSync(paths(approved).receipt)
    && (fs.statSync(paths(approved).receipt).mode & 0o777) === 0o600);
  check(`${name}: unrelated settings, hooks, permissions and project configuration survive`, unrelatedPreserved(approved));
  const matcher = JSON.parse(fs.readFileSync(paths(approved).settings, "utf8")).hooks?.PreToolUse
    ?.find((group) => group.hooks?.some((hook) => hook.command?.includes("secrets-guard.js") && !hook.command.includes("CLAUDE_PROJECT_DIR")))?.matcher ?? "";
  check(`${name}: registration now carries the Read matcher`, /\|Read\|/.test(matcher));
  if (want.projectCommit) {
    // The guard's own registration is replaced. One that names a project's folder is not the installer's, so it stays.
    const commands = JSON.parse(fs.readFileSync(paths(approved).settings, "utf8")).hooks.PreToolUse
      .flatMap((group) => group.hooks || []).map((hook) => hook.command || "").filter((command) => command.includes("secrets-guard.js"));
    check(`${name}: exactly one user-level guard registration, and a project-folder one is left alone`,
      commands.filter((command) => !command.includes("CLAUDE_PROJECT_DIR")).length === 1
      && commands.filter((command) => command.includes("CLAUDE_PROJECT_DIR")).length === (name.includes("-project-dir") ? 1 : 0), JSON.stringify(commands));
  }
  // The field canary from learner A, against the migrated guard: Claude's built-in Read of a synthetic,
  // content-free .env outside any project. The hook classifies by path metadata and never opens it.
  const outside = path.join(approved, "outside-project");
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, ".env"), "");
  const readCanary = spawnSync(process.execPath, [path.join(paths(approved).claudeHooks, "secrets-guard.js")], {
    input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: path.join(outside, ".env") } }), encoding: "utf8", cwd: outside });
  check(`${name}: migrated guard denies a built-in Read of a .env outside the project`, readCanary.status === 0
    && /"permissionDecision":"deny"/.test(readCanary.stdout), readCanary.stdout + readCanary.stderr);
  fs.rmSync(outside, { recursive: true, force: true });
  const settled = snapshot(approved);
  const second = run(approved, flags);
  check(`${name}: second application is idempotent and writes nothing`, second.status === 0 && /already current/.test(second.stdout) && snapshot(approved) === settled);
  fs.rmSync(approved, { recursive: true, force: true });
}

// ---- holds: the preview and the application report one cause, stage and next action ----------
function agree(label, home, flags, want) {
  const before = snapshot(home);
  const preview = json(run(home, ["--migration-preview", "--json", ...flags]));
  const applyRun = run(home, ["--diagnostic-json", ...flags]);
  const apply = json(applyRun);
  const fields = (report) => JSON.stringify([report?.failureClass, report?.firstFailedStage, report?.lastGoodStage,
    (report?.stages || []).filter((stage) => stage.status === "NOT_RUN").map((stage) => stage.id),
    report?.nextSafeAction]);
  check(`${label}: preview holds with ${want.failureClass}`, preview?.eligibility === "hold" && preview.failureClass === want.failureClass, JSON.stringify(preview));
  check(`${label}: application reports the same class, stages, downstream NOT_RUN and next action`, fields(preview) === fields(apply),
    `${fields(preview)}\n${fields(apply)}`);
  check(`${label}: first failed stage is ${want.firstFailedStage}, next action ${want.action}`, preview?.firstFailedStage === want.firstFailedStage
    && preview?.nextSafeAction?.action === want.action);
  check(`${label}: no approval or retry is offered for an unidentified or blocked installation`, preview?.nextSafeAction?.approvalRequired === false
    && apply?.nextSafeAction?.approvalRequired === false && apply?.nextSafeAction?.action !== "review-and-retry");
  check(`${label}: nothing written, downstream execution counters stay at zero, no path leaked`, snapshot(home) === before
    && preview?.writesAttempted === false && apply?.writesAttempted === false && apply?.writesCommitted === false
    && ["COMMIT_FILES", "REGISTER_HOOKS", "POST_VERIFY", "RECEIPT_COMMIT"].every((id) => apply?.stages?.find((stage) => stage.id === id)?.status === "NOT_RUN")
    && noStrayHome({ stdout: JSON.stringify(preview) + JSON.stringify(apply), stderr: "" }, home));
}
{
  const home = receiptFreeHome("recognized-mixed");
  fs.writeFileSync(path.join(paths(home).codexHooks, "secrets-guard.js"), "unreviewed bytes\n");
  agree("unknown bytes", home, [], { failureClass: "UNKNOWN_MANAGED_BYTES", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-ownership" });
}
{
  const home = receiptFreeHome("recognized-mixed");
  fs.writeFileSync(paths(home).settings, "{malformed settings");
  agree("malformed settings", home, [], { failureClass: "SETTINGS_INVALID", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-settings" });
}
{
  const home = receiptFreeHome("recognized-mixed");
  fs.writeFileSync(paths(home).receipt, JSON.stringify({ schemaVersion: 1, owner: "aibl-installer", clients: ["claude", "codex"],
    manifest: { ref: "forged", identity: "0".repeat(64) }, managedFiles: {}, source: { location: "x" } }));
  agree("forged receipt", home, [], { failureClass: "OWNERSHIP_INVALID", firstFailedStage: "OWNER_BINDING", action: "review-installer-receipt" });
}
{
  const home = receiptFreeHome("recognized-mixed");
  agree("recognized mix with one client selected", home, ["--claude"], { failureClass: "CLIENT_SELECTION_INCOMPLETE", firstFailedStage: "OWNER_BINDING", action: "rerun-with-required-clients" });
}
{
  const home = receiptFreeHome("legacy-two");
  agree("reviewed two-client legacy with one client selected", home, ["--codex"], { failureClass: "CLIENT_SELECTION_INCOMPLETE", firstFailedStage: "OWNER_BINDING", action: "rerun-with-required-clients" });
}
{
  const home = receiptFreeHome("recognized-mixed");
  const p = paths(home);
  fs.renameSync(p.claudeHooks, `${p.claudeHooks}-real`);
  fs.symlinkSync(`${p.claudeHooks}-real`, p.claudeHooks);
  agree("symlinked managed directory", home, [], { failureClass: "UNSAFE_TARGET", firstFailedStage: "INPUT_SCOPE", action: "review-private-ownership" });
}
{
  // individually reviewed files that are not a reviewed combination are never attributed
  const home = receiptFreeHome("legacy-two");
  put(path.join(paths(home).claudeHooks, "secrets-guard.js"), current("secrets-guard.js"));
  agree("known hashes in an unreviewed combination (current Claude guard, legacy rest)", home, [], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  const home = receiptFreeHome("legacy-two");
  put(path.join(paths(home).codexHooks, "secrets-guard.js"), current("secrets-guard.js"));
  agree("current Codex guard beside a legacy Claude installation", home, [], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  // learner A: the legacy release on both clients with a Codex tripwire adapter no reviewed source contains
  const home = receiptFreeHome("legacy-two");
  const unproven = Buffer.concat([current("codex-secrets-tripwire.mjs"), Buffer.from("// locally changed adapter\n")]);
  check("learner A stand-in tripwire is pinned by no identity", !pinnedEverywhere.includes(sha(unproven)));
  put(path.join(paths(home).codexHooks, "codex-secrets-tripwire.mjs"), unproven);
  agree("learner A: legacy release with an unproven Codex tripwire", home, [], { failureClass: "UNKNOWN_MANAGED_BYTES", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-ownership" });
  agree("learner A: the same installation with Claude alone selected", home, ["--claude"], { failureClass: "CLIENT_SELECTION_INCOMPLETE", firstFailedStage: "OWNER_BINDING", action: "rerun-with-required-clients" });
}
{
  // a course-deployed guard with one byte changed is not that release
  const home = receiptFreeHome("course-deployed-two");
  const edited = Buffer.from(fx("anos-2026-09-02", "secrets-guard.js"));
  edited[edited.length - 2] ^= 0x20;
  put(path.join(paths(home).claudeHooks, "secrets-guard.js"), edited);
  agree("course-deployed guard with one changed byte", home, [], { failureClass: "UNKNOWN_MANAGED_BYTES", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-ownership" });
}
{
  // two individually proven releases on two clients are not a reviewed combination
  const home = receiptFreeHome("course-deployed-two");
  for (const name of ["secrets-guard.js", "secrets-tripwire.js"]) put(path.join(paths(home).codexHooks, name), fx("legacy", name));
  put(path.join(paths(home).codexHooks, "codex-secrets-guard.mjs"), current("codex-secrets-guard.mjs"));
  agree("course-deployed Claude beside a legacy Codex installation", home, [], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  // a course-deployed adapter attributes nothing beside another release's guard
  const home = receiptFreeHome("legacy-two");
  put(path.join(paths(home).codexHooks, "codex-secrets-guard.mjs"), fx("anos-2026-09-02", "codex-secrets-guard.mjs"));
  agree("course-deployed Codex adapter beside a legacy guard", home, [], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  // and a course-deployed guard needs its own release's adapter, not the current one
  const home = receiptFreeHome("course-deployed-two");
  put(path.join(paths(home).codexHooks, "codex-secrets-guard.mjs"), current("codex-secrets-guard.mjs"));
  agree("course-deployed guard beside the current Codex adapter", home, [], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  const home = receiptFreeHome("course-deployed-two");
  agree("course-deployed two-client installation with one client selected", home, ["--codex"], { failureClass: "CLIENT_SELECTION_INCOMPLETE", firstFailedStage: "OWNER_BINDING", action: "rerun-with-required-clients" });
}
{
  // the course-deployed record is pinned by refresh-guard.mjs; any change to it is a source-integrity hold
  const home = receiptFreeHome("course-deployed-two");
  const hooksCopy = path.join(root, "tampered-course-source");
  fs.mkdirSync(hooksCopy);
  fs.cpSync(HOOKS, path.join(hooksCopy, "hooks"), { recursive: true });
  fs.appendFileSync(path.join(hooksCopy, "hooks", "secrets-guard.course-deployed.identities.json"), " ");
  const tampered = path.join(hooksCopy, "hooks", "refresh-guard.mjs");
  const go = (flags) => spawnSync(process.execPath, [tampered, ...flags], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8" });
  const before = snapshot(home);
  const preview = json(go(["--migration-preview", "--json"]));
  const apply = json(go(["--diagnostic-json"]));
  check("tampered course-deployed record: preview and application hold with SOURCE_INTEGRITY and write nothing",
    preview?.failureClass === "SOURCE_INTEGRITY" && apply?.failureClass === "SOURCE_INTEGRITY"
    && preview.eligibility !== "eligible-migration" && snapshot(home) === before, JSON.stringify(preview));
}
{
  // the workshop 64130d9 guard with one changed byte is not that release: it still holds
  const home = receiptFreeHome("workshop-64130d9-claude");
  const edited = Buffer.from(fx("workshop-64130d9", "secrets-guard.js"));
  edited[edited.length - 2] ^= 0x20;
  put(path.join(paths(home).claudeHooks, "secrets-guard.js"), edited);
  agree("workshop 64130d9 guard with one changed byte", home, ["--claude"], { failureClass: "UNKNOWN_MANAGED_BYTES", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-ownership" });
}
{
  // and so does a copy with an extra line added at the end
  const home = receiptFreeHome("workshop-64130d9-claude");
  put(path.join(paths(home).claudeHooks, "secrets-guard.js"),
    Buffer.concat([fx("workshop-64130d9", "secrets-guard.js"), Buffer.from("// edited locally\n")]));
  agree("workshop 64130d9 guard with a line added", home, ["--claude"], { failureClass: "UNKNOWN_MANAGED_BYTES", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-ownership" });
}
{
  // individually known workshop files from two different states are not one release
  const home = receiptFreeHome("workshop-64130d9-claude");
  for (const name of ["secrets-tripwire.js", "install.mjs"]) put(path.join(paths(home).claudeHooks, name), fx("workshop-9ab6044", name));
  agree("workshop 64130d9 guard beside the June workshop tripwire and installer", home, ["--claude"], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  // a workshop state attributes no adapter: an AWS supplement beside it is not a reviewed combination
  const home = receiptFreeHome("workshop-64130d9-claude");
  put(path.join(paths(home).claudeHooks, "aws-credential-guard.mjs"), current("aws-credential-guard.mjs"));
  agree("workshop 64130d9 guard beside an AWS supplement", home, ["--claude"], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  // a Claude-only workshop installation, previewed from Codex, asks to include Claude like any reviewed release
  const home = receiptFreeHome("workshop-64130d9-claude");
  agree("workshop 64130d9 Claude installation with only Codex selected", home, ["--codex"], { failureClass: "CLIENT_SELECTION_INCOMPLETE", firstFailedStage: "OWNER_BINDING", action: "rerun-with-required-clients" });
}
{
  // the workshop-installer record is pinned by refresh-guard.mjs; any change to it is a source-integrity hold
  const home = receiptFreeHome("workshop-64130d9-claude");
  const hooksCopy = path.join(root, "tampered-workshop-source");
  fs.mkdirSync(hooksCopy);
  fs.cpSync(HOOKS, path.join(hooksCopy, "hooks"), { recursive: true });
  fs.appendFileSync(path.join(hooksCopy, "hooks", "secrets-guard.workshop-installer.identities.json"), " ");
  const tampered = path.join(hooksCopy, "hooks", "refresh-guard.mjs");
  const go = (flags) => spawnSync(process.execPath, [tampered, ...flags], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8" });
  const before = snapshot(home);
  const preview = json(go(["--migration-preview", "--json", "--claude"]));
  const apply = json(go(["--diagnostic-json", "--claude"]));
  check("tampered workshop-installer record: preview and application hold with SOURCE_INTEGRITY and write nothing",
    preview?.failureClass === "SOURCE_INTEGRITY" && apply?.failureClass === "SOURCE_INTEGRITY"
    && preview.eligibility !== "eligible-migration" && snapshot(home) === before, JSON.stringify(preview));
}
// Project guards are attributed only byte for byte and only alone: every one of these still holds.
{
  const home = receiptFreeHome("project-0461546-claude");
  const edited = Buffer.from(projectBytes("0461546"));
  edited[edited.length - 2] ^= 0x20;
  put(path.join(paths(home).claudeHooks, "secrets-guard.js"), edited);
  agree("project guard with one changed byte", home, ["--claude"], { failureClass: "UNKNOWN_MANAGED_BYTES", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-ownership" });
}
{
  const home = receiptFreeHome("project-0461546-claude");
  put(path.join(paths(home).claudeHooks, "secrets-guard.js"), Buffer.from(projectBytes("0461546").toString("latin1").replace("\n", "\r\n"), "latin1"));
  agree("project guard with mixed line endings", home, ["--claude"], { failureClass: "UNKNOWN_MANAGED_BYTES", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-ownership" });
}
for (const [label, name, bytes] of [
  ["a reviewed tripwire", "secrets-tripwire.js", () => fx("legacy", "secrets-tripwire.js")],
  ["a reviewed installer", "install.mjs", () => fx("legacy", "install.mjs")],
  ["an AWS supplement", "aws-credential-guard.mjs", () => current("aws-credential-guard.mjs")],
]) {
  const home = receiptFreeHome("project-0461546-claude");
  put(path.join(paths(home).claudeHooks, name), bytes());
  agree(`project guard beside ${label}`, home, ["--claude"], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  const home = receiptFreeHome("project-0461546-claude");
  put(path.join(paths(home).claudeHooks, "secrets-tripwire.js"), Buffer.from("// not reviewed\n"));
  agree("project guard beside an unknown tripwire", home, ["--claude"], { failureClass: "UNKNOWN_MANAGED_BYTES", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-ownership" });
}
{
  // the lone-guard rule is for these records only: another release's guard alone is still a partial installation
  const home = receiptFreeHome("project-0461546-claude");
  put(path.join(paths(home).claudeHooks, "secrets-guard.js"), fx("workshop-64130d9", "secrets-guard.js"));
  agree("a workshop guard alone", home, ["--claude"], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  // Claude only: the same file alone in Codex's folder is not a reviewed installation
  const home = newHome();
  fs.mkdirSync(paths(home).codexHooks, { recursive: true });
  put(path.join(paths(home).codexHooks, "secrets-guard.js"), projectBytes("0461546"));
  agree("project guard alone in Codex", home, ["--codex"], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  const home = receiptFreeHome("project-0461546-claude");
  agree("project guard with only Codex selected", home, ["--codex"], { failureClass: "CLIENT_SELECTION_INCOMPLETE", firstFailedStage: "OWNER_BINDING", action: "rerun-with-required-clients" });
}
{
  const home = receiptFreeHome("project-0461546-claude");
  const copy = path.join(root, "tampered-project-source");
  fs.mkdirSync(copy);
  fs.cpSync(HOOKS, path.join(copy, "hooks"), { recursive: true });
  fs.appendFileSync(path.join(copy, "hooks", "secrets-guard.project-guard.identities.json"), " ");
  const go = (flags) => json(spawnSync(process.execPath, [path.join(copy, "hooks", "refresh-guard.mjs"), ...flags], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8" }));
  const before = snapshot(home);
  check("tampered project-guard record: preview and application hold with SOURCE_INTEGRITY and write nothing",
    go(["--migration-preview", "--json", "--claude"])?.failureClass === "SOURCE_INTEGRITY"
    && go(["--diagnostic-json", "--claude"])?.failureClass === "SOURCE_INTEGRITY" && snapshot(home) === before);
}
// The CRLF records are exact hashes, not a line-ending normalization: every one of these still holds.
{
  // an unknown CRLF file in the guard's place (no reviewed release, in any line endings, has these bytes)
  const home = receiptFreeHome("workshop-64130d9-crlf-claude");
  put(path.join(paths(home).claudeHooks, "secrets-guard.js"), Buffer.from("#!/usr/bin/env node\r\n// not a reviewed guard\r\nprocess.exit(0);\r\n"));
  agree("an unknown CRLF secrets-guard.js beside the workshop 64130d9 CRLF files", home, ["--claude"], { failureClass: "UNKNOWN_MANAGED_BYTES", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-ownership" });
}
{
  // the Windows copy of the 64130d9 guard with one changed byte
  const home = receiptFreeHome("workshop-64130d9-crlf-claude");
  const edited = Buffer.from(fx("workshop-64130d9-crlf", "secrets-guard.js"));
  edited[edited.length - 3] ^= 0x20;
  put(path.join(paths(home).claudeHooks, "secrets-guard.js"), edited);
  agree("workshop 64130d9 CRLF guard with one changed byte", home, ["--claude"], { failureClass: "UNKNOWN_MANAGED_BYTES", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-ownership" });
}
{
  // the Windows copy with a CRLF line added at the end
  const home = receiptFreeHome("workshop-64130d9-crlf-claude");
  put(path.join(paths(home).claudeHooks, "secrets-guard.js"),
    Buffer.concat([fx("workshop-64130d9-crlf", "secrets-guard.js"), Buffer.from("// edited locally\r\n")]));
  agree("workshop 64130d9 CRLF guard with a line added", home, ["--claude"], { failureClass: "UNKNOWN_MANAGED_BYTES", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-ownership" });
}
{
  // mixed line endings: the same content as the reviewed guard, but one CRLF turned back into LF.
  // Proves the managed files are never normalized before matching.
  const home = receiptFreeHome("workshop-64130d9-crlf-claude");
  const crlf = fx("workshop-64130d9-crlf", "secrets-guard.js").toString("latin1");
  const mixed = Buffer.from(crlf.replace("\r\n", "\n"), "latin1");
  check("the mixed-ending guard is the reviewed 64130d9 content once normalized", sha(toLf(mixed)) === workshopState("64130d9").files["secrets-guard.js"]);
  put(path.join(paths(home).claudeHooks, "secrets-guard.js"), mixed);
  agree("workshop 64130d9 guard with mixed line endings", home, ["--claude"], { failureClass: "UNKNOWN_MANAGED_BYTES", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-ownership" });
}
{
  // a CRLF guard beside the LF tripwire and installer of the same state is two records, not one release
  const home = receiptFreeHome("workshop-64130d9-crlf-claude");
  for (const name of ["secrets-tripwire.js", "install.mjs"]) put(path.join(paths(home).claudeHooks, name), fx("workshop-64130d9", name));
  agree("workshop 64130d9 CRLF guard beside its LF tripwire and installer", home, ["--claude"], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  // CRLF files from two different workshop states are not one release
  const home = receiptFreeHome("workshop-64130d9-crlf-claude");
  for (const name of ["secrets-tripwire.js", "install.mjs"]) put(path.join(paths(home).claudeHooks, name), fx("workshop-9ab6044-crlf", name));
  agree("workshop 64130d9 CRLF guard beside the June CRLF tripwire and installer", home, ["--claude"], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  // a CRLF workshop state attributes no adapter either
  const home = receiptFreeHome("workshop-64130d9-crlf-claude");
  put(path.join(paths(home).claudeHooks, "aws-credential-guard.mjs"), current("aws-credential-guard.mjs"));
  agree("workshop 64130d9 CRLF guard beside an AWS supplement", home, ["--claude"], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  // the current release's guard with CRLF endings is not a reviewed record: no normalization reached it
  const home = receiptFreeHome("workshop-64130d9-crlf-claude");
  put(path.join(paths(home).claudeHooks, "secrets-guard.js"), Buffer.from(current("secrets-guard.js").toString("latin1").replace(/\n/g, "\r\n"), "latin1"));
  agree("the current guard with CRLF endings beside workshop CRLF files", home, ["--claude"], { failureClass: "UNKNOWN_MANAGED_BYTES", firstFailedStage: "OWNER_DISCOVERY", action: "review-private-ownership" });
}
{
  const home = receiptFreeHome("legacy-claude");
  fs.rmSync(path.join(paths(home).claudeHooks, "secrets-tripwire.js"));
  agree("partial legacy installation (tripwire missing)", home, ["--claude"], { failureClass: "MIGRATION_TOPOLOGY_UNRECOGNIZED", firstFailedStage: "OWNER_BINDING", action: "escalate-unreviewed-topology" });
}
{
  // an unselected client's unrecognized files are preserved and never block
  const home = newHome();
  fs.mkdirSync(path.join(home, ".codex", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(home, ".codex", "hooks", "secrets-guard.js"), "unrelated synthetic Codex bytes\n");
  const claudeOnly = run(home, ["--claude"]);
  check("Claude-only install preserves an unselected client's unrecognized files", claudeOnly.status === 0
    && fs.readFileSync(path.join(home, ".codex", "hooks", "secrets-guard.js"), "utf8") === "unrelated synthetic Codex bytes\n");
}
{
  // a source-integrity failure is the same hold in the preview and in the application
  const home = receiptFreeHome("recognized-mixed");
  const hooksCopy = path.join(root, "tampered-source");
  fs.mkdirSync(hooksCopy);
  fs.cpSync(HOOKS, path.join(hooksCopy, "hooks"), { recursive: true });
  fs.appendFileSync(path.join(hooksCopy, "hooks", "secrets-guard.legacy.identities.json"), " ");
  const tampered = path.join(hooksCopy, "hooks", "refresh-guard.mjs");
  const go = (flags) => spawnSync(process.execPath, [tampered, ...flags], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8" });
  const before = snapshot(home);
  const preview = json(go(["--migration-preview", "--json"]));
  const apply = json(go(["--diagnostic-json"]));
  check("source integrity: preview and application agree on class, stage and next action",
    preview?.failureClass === "SOURCE_INTEGRITY" && apply?.failureClass === "SOURCE_INTEGRITY"
    && preview.firstFailedStage === "SOURCE_VERIFY" && apply.firstFailedStage === "SOURCE_VERIFY"
    && JSON.stringify(preview.nextSafeAction) === JSON.stringify(apply.nextSafeAction) && snapshot(home) === before);
}

{
  // A failure with no typed cause is reported honestly by stage: before any approval or effect it is an
  // unidentified installation (reviewed, never "approve and retry"); after approval a retry needs approval.
  const home = receiptFreeHome("recognized-mixed");
  const early = json(run(home, ["--diagnostic-json"], { AIBL_GUARD_TEST_HOME: home, AIBL_GUARD_TEST_FAIL_STAGE: "OWNER_DISCOVERY" }));
  check("an untyped failure before approval names private review, not approve-and-retry", early?.firstFailedStage === "OWNER_DISCOVERY"
    && early.nextSafeAction.action === "review-private-ownership" && early.nextSafeAction.approvalRequired === false, JSON.stringify(early?.nextSafeAction));
  const late = json(run(home, ["--diagnostic-json"], { AIBL_GUARD_TEST_HOME: home, AIBL_GUARD_TEST_FAIL_STAGE: "REGISTER_HOOKS" }));
  check("a failure after approval keeps review-and-retry with approval and a restored rollback", late?.firstFailedStage === "REGISTER_HOOKS"
    && late.nextSafeAction.action === "review-and-retry" && late.nextSafeAction.approvalRequired === true && late.rollback === "RESTORED");
}

try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
console.log(`\n${checks - failures.length}/${checks} history checks passed`);
process.exit(failures.length ? 1 : 0);
