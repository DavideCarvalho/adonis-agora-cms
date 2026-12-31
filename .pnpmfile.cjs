// The example is on TypeScript 6 and the packages on 7. `@adonisjs/assembler` peers on TypeScript, so
// pnpm would install everything that peers on the assembler twice, and `@adonis-agora/durable` refuses
// to boot when it is loaded twice. The assembler supports TypeScript 5 and 6, so it gets its own 6
// here. Install-time only: no published package changes.
module.exports = {
  hooks: {
    readPackage(pkg) {
      if (pkg.name === '@adonisjs/assembler') {
        delete pkg.peerDependencies?.typescript;
        pkg.dependencies = { ...pkg.dependencies, typescript: '6.0.3' };
      }
      return pkg;
    },
  },
};
