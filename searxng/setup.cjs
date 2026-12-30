const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

const directory = path.join(__dirname, 'config');
fs.mkdirSync(directory, { recursive: true });
const settings = path.join(directory, 'settings.yml');
if (!fs.existsSync(settings)) {
  fs.writeFileSync(settings, `use_default_settings: true\nserver:\n  secret_key: "${randomBytes(32).toString('hex')}"\nsearch:\n  formats:\n    - html\n    - json\n`);
}
