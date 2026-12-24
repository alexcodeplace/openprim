// Subpath/exports-map isolation check for the Astro island bundle.
// This consumer never imports @openprim/i18n/format or @openprim/i18n/plural; those symbols are
// not re-exported by the @openprim/i18n barrel, so they cannot enter the import graph.
// A dist scan for formatCurrency / PluralRules, and for Intl.NumberFormat page by page, confirms that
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

// Intl.NumberFormat is also in react-day-picker, the library of our Calendar, which can be a file of its own. So it is not
// forbidden in a file, but on a page: only the pages with a calendar or with Astryx may load it. This also shows when a page
// with another component brings the calendar along.
const NUMBER_FORMAT = 'Intl.NumberFormat';
const PAGES_WITH_IT = ['ui-look', 'ui-astryx-anchor-fallback', 'ui-astryx-capability'];

function forbiddenIn(file) {
  const name = file.split(path.sep).join('/');
  if (ENGINE_FIXTURE.test(name)) return ['formatCurrency'];
  return FORBIDDEN.filter((id) => id !== NUMBER_FORMAT);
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

/** Every file that a page loads: what its HTML names, and what those files import. */
function filesOf(html) {
  const seen = new Set();
  const visit = (name) => {
    const file = path.join(astroDir, name);
    if (seen.has(name) || !fs.existsSync(file)) return;
    seen.add(name);
    for (const [, next] of fs.readFileSync(file, 'utf8').matchAll(/["'`]\.\/([^"'`/]+\.js)["'`]/g)) visit(next);
  };
  for (const [, name] of html.matchAll(/\/_astro\/([^"'`/\s]+\.js)/g)) visit(name);
  return [...seen];
}

const pages = fs.readdirSync(distDir, { recursive: true }).map(String).filter((name) => name.endsWith('.html'));
const pagesWithIt = [];
for (const page of pages) {
  const name = page.split(path.sep).join('/').replace(/\/?index\.html$/, '');
  const files = filesOf(fs.readFileSync(path.join(distDir, page), 'utf8'))
    .filter((file) => fs.readFileSync(path.join(astroDir, file), 'utf8').includes(NUMBER_FORMAT));
  if (files.length === 0) continue;
  pagesWithIt.push(name);
  if (!PAGES_WITH_IT.includes(name)) for (const file of files) violations.push({ file: `${file}, which the page /${name} loads`, id: NUMBER_FORMAT });
}
if (!pagesWithIt.includes('ui-look')) {
  console.error('bundle-check FAIL: /ui-look shows a calendar, but its files are not found');
  process.exit(1);
}

if (violations.length > 0) {
  for (const { file, id } of violations) {
    console.error(`bundle-check FAIL: "${id}" found in ${file}`);
  }
  process.exit(1);
}

console.log('SUBPATH ISOLATION PASS: /format and /plural code absent from island bundle');
console.log(`CALENDAR PASS: ${NUMBER_FORMAT} is loaded only by ${pagesWithIt.map((name) => `/${name}`).join(', ')}`);
