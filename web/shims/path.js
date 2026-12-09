const join = (...p) => p.filter(Boolean).join('/').replace(/\/+/g, '/');
module.exports = { join, dirname: (p) => p.replace(/\/[^/]*$/, '') || '/', basename: (p) => p.split('/').pop(), extname: (p) => (p.match(/\.[^./]+$/) || [''])[0] };
