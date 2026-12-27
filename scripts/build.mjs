// Compiles every source file on its own, in ESM and CommonJS. Separate files keep the package tree shakeable and make
// sure that both the main entry and the plugins share one PaperloomError class.
import { execFileSync } from 'node:child_process';
import { cpSync, globSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });
const entryPoints = globSync('src/**/*.ts');
const common = { entryPoints, outbase: 'src', target: 'es2022', bundle: false, logLevel: 'warning' };
await Promise.all([
  build({ ...common, format: 'esm', outdir: 'dist/esm' }),
  build({ ...common, format: 'cjs', platform: 'node', outdir: 'dist/cjs' }),
]);
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.build.json'], { stdio: 'inherit' });
cpSync('dist/esm', 'dist/cjs', { recursive: true, filter: (f) => !f.endsWith('.js') });
writeFileSync('dist/cjs/package.json', '{ "type": "commonjs" }\n');
console.log('built dist/esm and dist/cjs');
