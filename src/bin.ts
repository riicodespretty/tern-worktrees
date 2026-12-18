import { readFileSync } from "node:fs";

import { main } from "@/cli/cli.ts";

const r = await main(process.argv.slice(2), () => readFileSync(0, "utf-8"));

process.stdout.write(r.stdout);

process.stderr.write(r.stderr);

process.exitCode = r.code;
