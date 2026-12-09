'use strict';
const s = { SQL: null, initial: null, db: null, dirty: false };
s.openDb = () => { s.db = s.initial ? new s.SQL.Database(s.initial) : new s.SQL.Database(); return s.db; };
module.exports = s;
