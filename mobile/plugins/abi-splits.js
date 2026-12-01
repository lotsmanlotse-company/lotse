// One APK per processor type instead of one big APK: phones get arm64-v8a (about half the size),
// the CI emulator gets x86_64.
const { withAppBuildGradle } = require("expo/config-plugins");

module.exports = function withAbiSplits(config) {
  return withAppBuildGradle(config, (c) => {
    const src = c.modResults.contents;
    if (!src.includes("// lotse: abi splits")) {
      c.modResults.contents = src.replace(
        /\nandroid\s*\{/,
        `\nandroid {\n    // lotse: abi splits\n    splits {\n        abi {\n            enable true\n            reset()\n            include "arm64-v8a", "x86_64"\n            universalApk false\n        }\n    }\n`,
      );
    }
    return c;
  });
};
