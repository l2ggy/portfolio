import { existsSync, readFileSync, writeFileSync } from "node:fs";

const source = readFileSync(new URL("../src/shared/monkeytype.js", import.meta.url));
const target = new URL("../public/js/shared/monkeytype.js", import.meta.url);

// The preview watches public/ too. Rewriting an unchanged file would retrigger the build.
if (!existsSync(target) || !source.equals(readFileSync(target))) writeFileSync(target, source);
