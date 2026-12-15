const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const main = path.resolve(__dirname, '../../../electron/main');

// Load only the handler under test and its shared refresh logic. Both see the
// same mocked dependencies regardless of their relative import paths.
function loadSettingsIpc(domain, dependency) {
  function load(file) {
    const module = { exports: {} };
    const filename = path.resolve(main, file);
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module, exports: module.exports, console,
      require(request) {
        if (request.startsWith('node:')) return require(request);
        const id = request.startsWith('.')
          ? path.relative(main, path.resolve(path.dirname(filename), request)).split(path.sep).join('/')
          : request;
        if (id === 'services/settings-refresh.cjs') return load(id);
        return dependency(id);
      },
    }, { filename });
    return module.exports;
  }
  return load('domains/' + domain + '/ipc.cjs');
}

module.exports = { loadSettingsIpc };
