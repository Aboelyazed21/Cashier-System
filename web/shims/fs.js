const schema = require('../../src/schema.sql');
module.exports = { readFileSync: () => schema, existsSync: () => false, mkdirSync() {}, writeFileSync() {}, unlinkSync() {} };
