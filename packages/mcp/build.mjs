// Builds the published package: one ESM file, dist/main.js. The SDK (@kinetrade/sdk, a workspace
// package that isn't published) is bundled in; the runtime dependencies stay external, so npm
// installs them as usual. esbuild is already in the tree (tsx uses it): no new dependency.
import { build } from "esbuild";
import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const external = Object.keys(pkg.dependencies ?? {}).flatMap((d) => [d, `${d}/*`]);
rmSync(here("./dist"), { recursive: true, force: true });
await build({
  entryPoints: [here("./src/main.ts")],
  outfile: here("./dist/main.js"),
  bundle: true, platform: "node", format: "esm", target: "node22",
  external, legalComments: "none", logLevel: "warning",
});
