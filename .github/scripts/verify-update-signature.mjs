#!/usr/bin/env node
/**
 * Check an updater signature exactly as installed apps will: against the public
 * key embedded in tauri.conf.json. Catches a wrong signing key before publishing.
 *
 *   node verify-update-signature.mjs <file> <file.sig> [tauri.conf.json]
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [file, signatureFile, configFile = join(dirname(fileURLToPath(import.meta.url)), '../../src-tauri/tauri.conf.json')] = process.argv.slice(2);
// Tauri wraps the minisign text files in base64.
const lines = (base64) => Buffer.from(base64.trim(), 'base64').toString('utf8').split(/\r?\n/);

const publicKey = Buffer.from(lines(JSON.parse(readFileSync(configFile, 'utf8')).plugins.updater.pubkey)[1], 'base64');
const [, encoded, comment, globalSignature] = lines(readFileSync(signatureFile, 'utf8'));
const signature = Buffer.from(encoded, 'base64');

function fail(message) {
  console.error(`Update signature rejected: ${message}`);
  process.exit(1);
}
if (signature.subarray(0, 2).toString() !== 'ED') fail('unexpected algorithm');
if (!signature.subarray(2, 10).equals(publicKey.subarray(2, 10))) fail('signed with a different key than the one embedded in the app');

const key = createPublicKey({
  key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publicKey.subarray(10)]),
  format: 'der',
  type: 'spki',
});
const digest = createHash('blake2b512').update(readFileSync(file)).digest();
if (!verify(null, digest, key, signature.subarray(10))) fail('file does not match its signature');
const trusted = Buffer.from(comment.replace(/^trusted comment: /, ''));
if (!verify(null, Buffer.concat([signature.subarray(10), trusted]), key, Buffer.from(globalSignature, 'base64'))) fail('trusted comment was altered');
console.log('Update signature valid for the public key embedded in the app.');
