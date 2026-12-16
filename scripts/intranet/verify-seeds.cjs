const { createHash } = require('node:crypto');
const { lstatSync, readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const approved = require('./approved-seeds.json');

function verifySeeds(root) {
  const actual = {};
  function visit(relative) {
    const file = join(root, relative);
    const stat = lstatSync(file);
    if (stat.isDirectory()) {
      for (const name of readdirSync(file)) visit(relative ? relative + '/' + name : name);
    } else if (!stat.isFile()) {
      throw new Error('Invalid seed entry: ' + relative);
    } else if (relative !== 'sha256.json') {
      const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
      if (approved.files[relative] !== digest) throw new Error('Unapproved seed file: ' + relative);
      actual[relative] = digest;
    }
  }
  visit('');
  if (!isDeepStrictEqual(actual, approved.files) ||
      !isDeepStrictEqual(JSON.parse(readFileSync(join(root, 'sha256.json'), 'utf8')), approved)) {
    throw new Error('Missing or mismatched intranet seeds');
  }
}

module.exports = { verifySeeds };
if (require.main === module) verifySeeds(process.argv[2]);
