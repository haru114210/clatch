// エディタのビルド (npm run build と start.bat から使う)
const { build } = require("esbuild");

const common = { bundle: true, absWorkingDir: __dirname, logLevel: "warning" };
Promise.all([
  build({ ...common, entryPoints: ["editor/app/renderer.ts"], format: "iife", target: "es2022", outfile: "dist/renderer.js", sourcemap: true }),
  build({ ...common, entryPoints: ["src/pipeline.ts"], platform: "node", format: "cjs", outfile: "dist/compiler.cjs" }),
]).catch(() => process.exit(1)); // エラーの中身は esbuild が出す
