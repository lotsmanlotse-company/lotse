// Lotse's apps share TypeScript sources (core/, cloud/, desktop/) that import each other with
// ".js" suffixes (Node ESM style). Metro serves the whole repository and maps "./x.js" to "./x.ts".
const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const repoRoot = path.resolve(projectRoot, "..");
const config = getDefaultConfig(projectRoot);

config.watchFolders = [...new Set([...(config.watchFolders ?? []), repoRoot])];
config.resolver.nodeModulesPaths = [path.join(projectRoot, "node_modules")];
// Only the shared sources, never the other apps' own node_modules or build output.
config.resolver.blockList = [
  /.*\/(core|cloud|desktop)\/node_modules\/.*/,
  /.*\/(core|cloud|desktop)\/dist\/.*/,
  /.*\/\.git\/.*/,
];

const upstream = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = upstream ?? context.resolveRequest;
  if (moduleName.startsWith(".") && moduleName.endsWith(".js")) {
    try {
      return resolve(context, moduleName.slice(0, -3) + ".ts", platform);
    } catch {
      /* a real .js file */
    }
  }
  return resolve(context, moduleName, platform);
};

module.exports = config;
