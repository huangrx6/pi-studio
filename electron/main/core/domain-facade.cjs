/**
 * 领域门面惰性导出辅助函数。
 *
 * 允许各领域 `index.cjs` 显式声明跨领域公共 API，同时按需加载对应子模块：
 * - 避免 CommonJS 跨领域双向引用时的部分导出问题；
 * - 避免纯 Node 单元测试加载非必需的 Electron 依赖；
 * - 保持 `name in exports` 与解构导入 `const { a } = require('../domain/index.cjs')` 完全兼容。
 */
function defineLazyFacade(target, modules) {
  for (const [loader, names] of modules) {
    let loaded;
    const load = () => (loaded || (loaded = loader()));
    for (const name of names) {
      Object.defineProperty(target, name, {
        enumerable: true,
        configurable: true,
        get() {
          return load()[name];
        },
      });
    }
  }
  return target;
}

module.exports = { defineLazyFacade };
