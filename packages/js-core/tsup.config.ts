import { defineConfig } from 'tsup';

// dist/index.js = CommonJS (Node require, Jest, older bundlers),
// dist/index.mjs = ES module (modern bundlers, tree shaking). Metro reads src/ via the "react-native" field.
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['cjs', 'esm'],
  outExtension: ({ format }) => ({ js: format === 'esm' ? '.mjs' : '.js' }),
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2019',
  tsconfig: 'tsconfig.build.json',
});
