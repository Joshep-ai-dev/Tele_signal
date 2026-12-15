// Bundles the Telegram client (teleproto) for the extension's offscreen page.
// Run: npm run build
import * as esbuild from 'esbuild';
import { readFileSync } from 'fs';

const out = '../offscreen/telegram.bundle.js';

// teleproto speeds up decoding with `new Function` and falls back to plain code when that fails.
// Extensions forbid it (each try logs a CSP error), so go straight to the fallback.
const noEval = {
  name: 'no-eval',
  setup(build) {
    build.onLoad({ filter: /teleproto[\\/]tl[\\/]runtime[\\/]fieldCodec\.js$/ }, args => ({
      contents: readFileSync(args.path, 'utf8').replace(/new Function\s*\(/g, '(function(){ throw new Error("eval disabled"); })('),
      loader: 'js'
    }));
  }
};

await esbuild.build({
  entryPoints: ['src/offscreen-telegram.js'],
  outfile: out,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome116'],
  minify: true,
  legalComments: 'eof',
  plugins: [noEval],
  logLevel: 'info'
});

// Chrome extensions (Manifest V3) refuse eval / new Function.
const code = readFileSync(out, 'utf8');
const bad = [/\beval\s*\(/, /new Function\s*\(/].filter(re => re.test(code));
if (bad.length) {
  console.error('WARNING: bundle contains', bad.map(String).join(', '), '- check it still runs under the extension CSP');
  process.exitCode = 1;
} else {
  console.log('OK: no eval / new Function in the bundle');
}
