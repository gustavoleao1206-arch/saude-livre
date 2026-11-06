#!/usr/bin/env node
// Scope guard — impede que uma branch do Codex (feature/codex-*) altere arquivos fora
// do escopo de frontend definido em .ai/scope/codex.json.
//
// Uso:
//   node scripts/scope-guard.mjs                       # branch atual vs develop (+ alterações locais)
//   node scripts/scope-guard.mjs --base origin/develop --branch feature/codex-T-0001-app-shell
//   node scripts/scope-guard.mjs --files a.ts,b.ts --branch feature/codex-T-0001
//
// Saída: código 0 se tudo estiver no escopo; 1 com a lista de violações.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { matchesGlob, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, all) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), all[i + 1]?.startsWith('--') ? true : (all[i + 1] ?? true)]);
    return acc;
  }, []),
);

const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();
const lines = (s) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

const policy = JSON.parse(readFileSync(resolve(ROOT, '.ai/scope/codex.json'), 'utf8'));
const branch = typeof args.branch === 'string' ? args.branch : git('symbolic-ref', '--short', 'HEAD');
const match = new RegExp(policy.branchPattern).exec(branch);

if (!match) {
  console.warn(`scope-guard: branch "${branch}" não é do Codex — nenhuma restrição de escopo aplicada.`);
  process.exit(0);
}
const task = match[1];

let files;
if (typeof args.files === 'string') {
  files = args.files
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);
} else {
  const base = typeof args.base === 'string' ? args.base : 'develop';
  const committed = lines(git('diff', '--name-only', `${base}...HEAD`));
  const local = args['committed-only']
    ? []
    : [...lines(git('diff', '--name-only', 'HEAD')), ...lines(git('ls-files', '--others', '--exclude-standard'))];
  files = [...new Set([...committed, ...local])];
}

// Escopo por tarefa (opcional): .ai/scope/T-NNNN.json restringe "allowed" e soma "forbidden"/"contentRules".
// Necessário quando duas tarefas do Codex correm em paralelo sem poder tocar os mesmos arquivos.
const taskPolicyPath = resolve(ROOT, `.ai/scope/${task}.json`);
const taskPolicy = existsSync(taskPolicyPath) ? JSON.parse(readFileSync(taskPolicyPath, 'utf8')) : null;
const allowedGlobs = taskPolicy?.allowed ?? policy.allowed;
const forbiddenGlobs = [...policy.forbidden, ...(taskPolicy?.forbidden ?? [])];
policy.contentRules = [...(policy.contentRules ?? []), ...(taskPolicy?.contentRules ?? [])];

const allowed = allowedGlobs.map((g) => g.replaceAll('{task}', task));
// A política da tarefa só pode RESTRINGIR: o arquivo precisa estar também no escopo global do Codex.
const inGlobal = (f) => policy.allowed.some((g) => matchesGlob(f, g.replaceAll('{task}', task)));
const isAllowed = (f) =>
  allowed.some((g) => matchesGlob(f, g)) && inGlobal(f) && !forbiddenGlobs.some((g) => matchesGlob(f, g));
if (taskPolicy) console.warn(`scope-guard: usando escopo específico de ${task} (.ai/scope/${task}.json).`);

const violations = files.filter((f) => !isAllowed(f)).map((f) => `fora do escopo: ${f}`);

for (const rule of policy.contentRules ?? []) {
  if (!files.includes(rule.file)) continue;
  const path = resolve(ROOT, rule.file);
  if (!existsSync(path) || !readFileSync(path, 'utf8').includes(rule.mustContain)) {
    violations.push(`${rule.file}: deve conter "${rule.mustContain}" — ${rule.reason}`);
  }
}

if (violations.length > 0) {
  console.error(`scope-guard: ${violations.length} violação(ões) na branch ${branch} (${task}):`);
  for (const v of violations) console.error(`  ✗ ${v}`);
  console.error('Arquivos fora do escopo do Codex exigem tarefa do Claude (ver AGENTS.md).');
  process.exit(1);
}
console.warn(`scope-guard: ${files.length} arquivo(s) verificados na branch ${branch} — todos no escopo de ${task}.`);
