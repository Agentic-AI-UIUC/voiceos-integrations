import { build } from "esbuild";
await build({
  entryPoints: ["source/server.ts"],
  outfile: "server.ts",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  banner: { js: "// Portable VoiceOS Webflow MCP server. Generated from source/server.ts and source/catalog.ts. Run npm run build after editing source." }
});
