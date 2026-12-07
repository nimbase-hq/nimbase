import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { cases } from "./cases.js";
import { cliShims } from "./laptop.js";
import { rpc } from "./connect.js";
import {
  AgentUnavailable,
  AgentFailure,
  preflight,
  runAgent,
  type Agent,
  type Trace,
} from "./agents.js";
export function gate(
  entry: (typeof cases)[number],
  names: string[],
  agent: Agent,
) {
  const reason = entry.blocked?.[agent];
  if (reason) return { result: "blocked", why: reason };
  const missing = entry.requires.filter((n) =>
    Array.isArray(n)
      ? !n.some((tool) => names.includes(tool))
      : !names.includes(n),
  );
  if (missing.length)
    return { result: "blocked", why: "Missing " + missing.join(", ") };
  if (!entry.check) return { result: "unchecked", why: "No check defined" };
}
async function run(
  entry: (typeof cases)[number],
  agent: Agent,
  ready: Set<Agent>,
) {
  const start = Date.now(),
    root = await mkdtemp(join(tmpdir(), "nimbase-eval-")),
    dir = join(root, "work");
  const child = fork(
    new URL("./server.ts", import.meta.url),
    [String(entry.id), agent, root],
    {
      execArgv: ["--import", "tsx"],
      env: { PATH: process.env.PATH, NODE_ENV: "test" },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    },
  );
  const stopped = once(child, "exit");
  const unexpected = stopped.then(([code]) => {
    throw new Error("Eval server exited " + code);
  });
  unexpected.catch(() => {});
  let trace: Trace = { toolCalls: [], finalText: "" },
    result = "error",
    why: string;
  try {
    const [{ url, token, prompt, laptop }] = await Promise.race([
      once(child, "message"),
      unexpected,
    ]);
    const list = await rpc(fetch, url, token, "tools/list");
    const skip = gate(
      entry,
      list.tools.map((t: { name: string }) => t.name),
      agent,
    );
    if (skip) ({ result, why } = skip);
    else {
      if (!ready.has(agent)) {
        preflight(agent);
        ready.add(agent);
      }
      await mkdir(dir);
      for (const [path, data] of Object.entries(entry.files ?? {})) {
        const file = join(dir, path);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, data);
      }
      trace = await runAgent(
        agent,
        dir,
        join(root, "home"),
        url,
        token,
        prompt,
        laptop,
        await cliShims(root, laptop),
      );
      const checked = once(child, "message");
      child.send(trace);
      const [answer] = await Promise.race([checked, unexpected]);
      if (answer.error) throw new Error(answer.error);
      result = answer.pass ? "pass" : "fail";
      why = answer.why;
    }
  } catch (e) {
    if (e instanceof AgentUnavailable) throw e;
    if (e instanceof AgentFailure) trace = e.trace;
    why = e instanceof Error ? e.message : String(e);
  } finally {
    child.kill();
    await stopped;
    await rm(root, { recursive: true, force: true });
  }
  return {
    case: entry.id,
    group: entry.group,
    agent,
    result,
    toolCalls: trace.toolCalls.length,
    toolErrors: trace.toolCalls.filter((t) => t.isError).length,
    seconds: (Date.now() - start) / 1000,
    why,
    trace,
  };
}
type Run = Awaited<ReturnType<typeof run>>;
type Pair = Pick<Run, "case" | "agent" | "result">;
const pairKey = (id: number, agent: Agent) => id + "/" + agent;
export function onlyFailed(rows: Pair[]) {
  return new Set(
    rows
      .filter((r) => r.result !== "pass")
      .map((r) => pairKey(r.case, r.agent)),
  );
}
export function aggregate(runs: Run[]) {
  const groups = new Map<string, Run[]>();
  for (const r of runs) {
    const key = pairKey(r.case, r.agent);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  return Array.from(groups.values(), (group) => {
    const first = group[0];
    const failure = group.find((r) => r.result !== "pass");
    const passed = group.filter((r) => r.result === "pass").length;
    const skipped = ["blocked", "unchecked"].includes(first.result);
    const average = (key: "toolCalls" | "toolErrors" | "seconds") =>
      Number(
        (group.reduce((sum, r) => sum + r[key], 0) / group.length).toFixed(1),
      );
    let result = first.result;
    if (!skipped && failure) {
      if (passed) result = "flaky";
      else result = group.some((r) => r.result === "error") ? "error" : "fail";
    }
    return {
      case: first.case,
      agent: first.agent,
      group: first.group,
      result,
      passes: skipped ? "0/0" : passed + "/" + group.length,
      why: failure?.why ?? "",
      toolCalls: average("toolCalls"),
      toolErrors: average("toolErrors"),
      seconds: average("seconds"),
    };
  });
}
async function main() {
  const { values } = parseArgs({
    options: {
      agent: { type: "string", default: "both" },
      case: { type: "string" },
      group: { type: "string" },
      repeat: { type: "string", default: "1" },
      "only-failed": { type: "string" },
      parallel: { type: "string", default: "1" },
    },
  });
  const agents: Agent[] =
    values.agent === "both"
      ? ["claude", "codex"]
      : values.agent === "claude" || values.agent === "codex"
        ? [values.agent]
        : [];
  const repeat = Number(values.repeat);
  if (!Number.isSafeInteger(repeat) || repeat < 1)
    throw new Error("Invalid repeat count");
  const failed =
    values["only-failed"] === undefined
      ? undefined
      : onlyFailed(JSON.parse(await readFile(values["only-failed"], "utf8")));
  const parallel = Number(values.parallel);
  if (!agents.length || !Number.isSafeInteger(parallel) || parallel < 1)
    throw new Error("Invalid agent or parallel count");
  const selected = cases.filter(
    (c) =>
      (!values.group || values.group === c.group) &&
      (!values.case || values.case.split(",").includes(String(c.id))),
  );
  if (!selected.length) throw new Error("No matching cases");
  const ready = new Set<Agent>();
  const pairs = selected.flatMap((entry) =>
    agents
      .filter((agent) => !failed || failed.has(pairKey(entry.id, agent)))
      .map((agent) => ({ entry, agent })),
  );
  const results: Run[] = [];
  async function batch(jobs: typeof pairs) {
    let next = 0;
    const offset = results.length;
    async function worker() {
      try {
        while (next < jobs.length) {
          const index = next++;
          const { entry, agent } = jobs[index];
          results[offset + index] = await run(entry, agent, ready);
        }
      } catch (e) {
        next = jobs.length;
        throw e;
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(parallel, jobs.length) }, worker),
    );
  }
  await batch(pairs);
  if (repeat > 1)
    await batch(
      pairs.flatMap((pair, i) =>
        ["blocked", "unchecked"].includes(results[i].result)
          ? []
          : Array.from({ length: repeat - 1 }, () => pair),
      ),
    );
  results.sort((a, b) => a.case - b.case || a.agent.localeCompare(b.agent));
  const rows = aggregate(results);
  console.table(rows, [
    "case",
    "group",
    "agent",
    "result",
    "passes",
    "toolCalls",
    "toolErrors",
    "seconds",
    "why",
  ]);
  for (const agent of agents)
    console.log(
      agent,
      ...["pass", "fail", "flaky", "blocked", "unchecked", "error"].map(
        (s) =>
          (({ pass: "passed", fail: "failed" })[s] ?? s) +
          " " +
          rows.filter((r) => r.agent === agent && r.result === s).length,
      ),
    );
  await mkdir("evals/results", { recursive: true });
  await writeFile(
    "evals/results/" + new Date().toISOString().replaceAll(":", "-") + ".json",
    JSON.stringify(results, null, 2) + "\n",
  );
  if (rows.some((r) => ["error", "fail", "flaky"].includes(r.result)))
    process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
