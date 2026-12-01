const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const protocolRoot = path.resolve(projectRoot, '../protocol');

const config = getDefaultConfig(projectRoot);

config.watchFolders = [protocolRoot];
config.resolver.nodeModulesPaths = [path.resolve(projectRoot, 'node_modules')];
config.resolver.extraNodeModules = {
  '@pi-studio/remote-protocol': protocolRoot,
};
// Ensure Metro resolves package exports cleanly for @noble/* and @pi-studio/remote-protocol
config.resolver.unstable_enablePackageExports = true;

module.exports = config;
