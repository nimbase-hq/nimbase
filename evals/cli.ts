import { run } from "../cli/run.js";

process.exitCode = await run(process.argv.slice(2), {
  open: async () => {
    console.error("Interactive sign-in is unavailable in an eval.");
    process.exit(1);
  },
});
