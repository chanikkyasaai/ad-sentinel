// Offline manifest validation against the JSON schema bundled with @forge/cli (no login needed).
// node scripts/validate-manifest.mjs [path-to-forge-cli-node_modules]
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const base = process.argv[2] ?? join(process.env.HOME, '.nvm/versions/node/v22.24.0/lib/node_modules/@forge/cli/node_modules');
const require = createRequire(join(base, 'x.js'));
const Ajv = require('ajv');
const YAML = require('yaml');
const schema = JSON.parse(readFileSync(join(base, '@forge/manifest/out/schema/manifest-schema.json'), 'utf8'));
const manifest = YAML.parse(readFileSync('manifest.yml', 'utf8'));
// app.rovo is accepted by `forge lint` (registered app) but missing from the schema bundled with CLI 16.1.0.
if (manifest.app?.rovo) { delete manifest.app.rovo; console.log('note: app.rovo skipped (not in bundled schema; forge lint accepts it)'); }
const ajv = new Ajv({ strict: false, allErrors: true });
const ok = ajv.validate(schema, manifest);
if (ok) { console.log('manifest.yml: valid against bundled Forge manifest schema'); process.exit(0); }
for (const e of ajv.errors) console.log(e.instancePath, e.message, JSON.stringify(e.params));
process.exit(1);
