#!/usr/bin/env node
// Keeps the SDK version strings in source code equal to the published package versions.
//   node scripts/sync-versions.mjs          rewrite the constants
//   node scripts/sync-versions.mjs --check  fail (exit 1) if any constant is out of date
// Runs after `changeset version` (pnpm version-packages) and in CI.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const npmVersion = (p) => JSON.parse(read(p)).version;
const gradleVersion = /^VERSION_NAME=(.+)$/m.exec(read('packages/android/gradle.properties'))[1].trim();
const pubVersion = /^version:\s*(\S+)/m.exec(read('packages/flutter/pubspec.yaml'))[1];

const targets = [
  { file: 'packages/react-native/src/client.ts', re: /(export const SDK_VERSION = ')([^']*)(')/, version: npmVersion('packages/react-native/package.json') },
  { file: 'packages/android/core/src/main/kotlin/dev/pixelfree/core/Types.kt', re: /(SdkInfo\("pixelfree-kotlin-core", ")([^"]*)("\))/, version: gradleVersion },
  { file: 'packages/android/pixelfree-android/src/main/java/dev/pixelfree/android/Pixelfree.kt', re: /(const val SDK_VERSION: String = ")([^"]*)(")/, version: gradleVersion },
  { file: 'packages/flutter/lib/src/core/analytics_core.dart', re: /(const String kSdkVersion = ')([^']*)(')/, version: pubVersion },
];

const check = process.argv.includes('--check');
let stale = 0;
for (const t of targets) {
  const src = read(t.file);
  const m = t.re.exec(src);
  if (!m) throw new Error(`version constant not found in ${t.file}`);
  if (m[2] === t.version) continue;
  stale++;
  if (check) console.error(`${t.file}: has ${m[2]}, package version is ${t.version}`);
  else {
    writeFileSync(join(root, t.file), src.replace(t.re, `$1${t.version}$3`));
    console.log(`${t.file}: ${m[2]} -> ${t.version}`);
  }
}
if (check && stale) {
  console.error('Run: node scripts/sync-versions.mjs');
  process.exit(1);
}
if (!stale) console.log('SDK version constants are up to date.');
