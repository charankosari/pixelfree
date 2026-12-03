#!/usr/bin/env node
// Generates the Android project (not committed) and adds what a real shop app declares:
// INTERNET + POST_NOTIFICATIONS permissions.
//   node tool/prepare.mjs   (from examples/flutter-shop)
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!existsSync(resolve(root, 'android'))) {
  execSync('flutter create --platforms=android --org dev.pixelfree.example --project-name flutter_shop .', {
    cwd: root,
    stdio: 'inherit',
    shell: true,
  });
}
const manifest = resolve(root, 'android/app/src/main/AndroidManifest.xml');
let xml = readFileSync(manifest, 'utf8');
for (const perm of ['android.permission.INTERNET', 'android.permission.POST_NOTIFICATIONS']) {
  if (!xml.includes(perm)) xml = xml.replace(/<application/, `<uses-permission android:name="${perm}" />\n    <application`);
}
xml = xml.replace(/android:label="[^"]*"/, 'android:label="Pixelfree Shop"');
writeFileSync(manifest, xml);
// flutter create writes a widget test for the counter template; it doesn't apply here.
const counterTest = resolve(root, 'test/widget_test.dart');
if (existsSync(counterTest) && readFileSync(counterTest, 'utf8').includes('Counter increments')) {
  writeFileSync(counterTest, "void main() {}\n");
}
console.log('flutter-shop: android/ ready (permissions: INTERNET, POST_NOTIFICATIONS)');
