// Build the deployable static site in a new directory. The checkout remains unconfigured.
const fs = require('node:fs');
const path = require('node:path');
const { build, write } = require('./build-offline-manifest.cjs');

function main() {
  const destination = process.argv[2];
  if (!destination) throw Error('Provide a new output directory.');
  const mode = process.env.HSK_RELEASE_MODE || 'family';
  if (!['family', 'recovery'].includes(mode)) throw Error('Unknown Pages release mode.');
  const config = mode === 'recovery' ? null : cloudConfig();

  const source = path.resolve(__dirname, '..');
  const output = path.resolve(destination);
  const files = build(source).resources.map(resource => resource.url);
  fs.mkdirSync(output, {mode: 0o755});
  for (const name of [...files, 'sw.js']) {
    if (name === 'offline-version.js' || name === 'sync-config.js') continue;
    const target = path.join(output, name);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.copyFileSync(path.join(source, name), target);
  }
  fs.writeFileSync(path.join(output, 'sync-config.js'), 'globalThis.HSK_SYNC_CONFIG = ' + JSON.stringify(config) + ';\n');
  const release = write(output);
  console.log(`${release.version} · ${release.resources.length} resources · ${release.bytes} bytes · ${mode}`);
}

function cloudConfig() {
  const url = process.env.HSK_SUPABASE_URL;
  const publicKey = process.env.HSK_SUPABASE_PUBLISHABLE_KEY;
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(url ?? '')) {
    throw Error('HSK_SUPABASE_URL must be the hosted Supabase project origin.');
  }
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(publicKey ?? '')) {
    throw Error('HSK_SUPABASE_PUBLISHABLE_KEY must be a publishable key.');
  }
  return {url: new URL(url).origin, publicKey};
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
