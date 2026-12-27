#!/usr/bin/env node
/**
 * Version helper for the GitHub release workflow. No dependency, no network.
 *
 *   node release-version.mjs check <version>   Validate against existing git tags
 *   node release-version.mjs set <version>     Write it to every manifest and lockfile
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FORMAT = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;

const JSON_VERSION = /^( {2}"version": ")[^"]+(")/m;
const CARGO_VERSION = /^(\[package\]\n(?:(?!\[).*\n)*?version = ")[^"]+(")/m;
const lockVersion = (name) => new RegExp(`(\\[\\[package\\]\\]\\nname = "${name}"\\nversion = ")[^"]+(")`);
const TARGETS = [
  ['package.json', JSON_VERSION],
  ['src-tauri/tauri.conf.json', JSON_VERSION],
  ['src-tauri/Cargo.toml', CARGO_VERSION],
  ['src-tauri/crates/mcp-bridge/Cargo.toml', CARGO_VERSION],
  ['src-tauri/Cargo.lock', lockVersion('lexena')],
  ['src-tauri/crates/mcp-bridge/Cargo.lock', lockVersion('lexena-mcp')],
];

/** A stable version sorts after all of its betas. */
function parse(version) {
  const match = FORMAT.exec(version);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? Infinity : Number(match[4])];
}
function compare(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
}

const [command, version] = process.argv.slice(2);
try {
  const wanted = parse(version ?? '');
  if (!wanted) throw Error(`Version must look like 3.4.0 or 3.4.0-beta.1 (got: ${version})`);
  if (command === 'check') {
    const tags = execFileSync('git', ['tag', '-l', 'v*'], { cwd: ROOT, encoding: 'utf8' }).split('\n');
    const known = tags.map((tag) => tag.trim().slice(1)).filter(parse);
    const newest = known.sort((a, b) => compare(parse(a), parse(b))).at(-1);
    if (newest && compare(wanted, parse(newest)) <= 0) throw Error(`${version} is not newer than ${newest}`);
    console.log(`${version} is newer than ${newest ?? 'nothing'}`);
  } else if (command === 'set') {
    for (const [file, pattern] of TARGETS) {
      const path = join(ROOT, file);
      const content = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
      if (!pattern.test(content)) throw Error(`Version not found in ${file}`);
      writeFileSync(path, content.replace(pattern, `$1${version}$2`));
      console.log(`${file} -> ${version}`);
    }
  } else throw Error('Usage: release-version.mjs <check|set> <version>');
} catch (error) {
  console.error(`release-version: ${error.message}`);
  process.exitCode = 1;
}
