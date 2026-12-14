// Copies the protocol schema into the package before `npm pack` / `npm publish`,
// so the published server does not depend on the repository layout.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(pkg, 'schema'), { recursive: true });
copyFileSync(join(pkg, '../../protocol/schema/batch.v1.schema.json'), join(pkg, 'schema/batch.v1.schema.json'));
