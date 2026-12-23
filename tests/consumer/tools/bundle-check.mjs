// Subpath/exports-map isolation check for the Astro island bundle.
// This consumer never imports @openprim/i18n/format or @openprim/i18n/plural; those symbols are
// not re-exported by the @openprim/i18n barrel, so they cannot enter the import graph.
// A dist scan for formatCurrency / Intl.NumberFormat / PluralRules confirms that
// subpath isolation holds — not that esbuild dropped unused exports from an imported module.
// The genuine bundler tree-shaking proof (unused exports from an IMPORTED module dropped)
// lives in the repo-root tools/bundle-check.mjs (esbuild-based).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, '..', 'dist');
const astroDir = path.join(distDir, '_astro');

const FORBIDDEN = ['formatCurrency', 'Intl.NumberFormat', 'PluralRules'];

function collectJsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectJsFiles(full));
    } else if (entry.name.endsWith('.js')) {
      files.push(full);
    }
  }
  return files;
}

const jsFiles = collectJsFiles(astroDir.length > 0 && fs.existsSync(astroDir) ? astroDir : distDir);

if (jsFiles.length === 0) {
  console.error('bundle-check: no built JS files found under', distDir);
  process.exit(1);
}

// Astryx engine fixture islands (UiAstryx*.js) bundle @astryxdesign/core, which uses
// Intl.NumberFormat/PluralRules itself; they never touch @openprim/i18n, so only the i18n
// symbol stays forbidden there.
const ENGINE_FIXTURE = /(^|\/)UiAstryx[^/]*\.js$/;

// The ui-look page shows our Calendar. Its library, react-day-picker, writes the numbers of the days with
// Intl.NumberFormat (DateLib.js). The two other symbols would come from @openprim/i18n, so they stay forbidden.
const CALENDAR_FIXTURE = /(^|\/)UiLookHarness[^/]*\.js$/;

function forbiddenIn(file) {
  const name = file.split(path.sep).join('/');
  if (ENGINE_FIXTURE.test(name)) return ['formatCurrency'];
  if (CALENDAR_FIXTURE.test(name)) return FORBIDDEN.filter((id) => id !== 'Intl.NumberFormat');
  return FORBIDDEN;
}

const violations = [];

for (const file of jsFiles) {
  const content = fs.readFileSync(file, 'utf8');
  for (const id of forbiddenIn(file)) {
    if (content.includes(id)) {
      violations.push({ file: path.relative(path.join(__dirname, '..'), file), id });
    }
  }
}

if (violations.length > 0) {
  for (const { file, id } of violations) {
    console.error(`bundle-check FAIL: "${id}" found in ${file}`);
  }
  process.exit(1);
}

console.log('SUBPATH ISOLATION PASS: /format and /plural code absent from island bundle');
