import {
  createContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ArrowLeft, ArrowUpRight, Check, ChevronRight } from "lucide-react";
import { agents } from "../../shared/skills";
import { request } from "../lib/api";
import {
  agentOptions as options,
  agentLink,
  matchesAgent,
  setupPrompt,
  type Agent,
} from "../lib/agent-setup";
import { PromptCopy } from "./prompt-copy";
import { Tabs, TabsList, TabsTrigger, TabsPanel } from "./ui/tabs";
import { AgentLogo } from "./agent-logos";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { IconButton } from "./ui/icon-button";
import { CommandBlock } from "./ui/command-block";
import { Dialog, DialogContent, DialogFooter } from "./ui/dialog";

export const ConnectAgent = createContext<(() => void) | null>(null);

function useConnection(agent: Agent) {
  const [started] = useState(() => Date.now());
  const [state, setState] = useState<"waiting" | "connected" | "error">(
    "waiting",
  );
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    let pending = false;
    let confirmed = false;
    const refresh = async () => {
      if (pending || confirmed) return;
      pending = true;
      try {
        const data = await request("agents", agents);
        if (!active) return;
        confirmed = data.some(
          (connection) =>
            matchesAgent(connection.name, agent) &&
            Date.parse(connection.lastUsedAt) >= started,
        );
        setState(confirmed ? "connected" : "waiting");
      } catch {
        if (active) setState("error");
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2000);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [agent, started, revision]);
  return { state, retry: () => setRevision((value) => value + 1) };
}

function AgentPicker({ onSelect }: { onSelect: (agent: Agent) => void }) {
  return (
    <div className="grid gap-4">
      <Tabs defaultValue="coding">
        <TabsList aria-label="Agent type" className="mb-3">
          <TabsTrigger value="coding">Coding agents</TabsTrigger>
          <TabsTrigger value="chat">AI chat</TabsTrigger>
        </TabsList>
        {(["coding", "chat"] as const).map((group) => (
          <TabsPanel key={group} value={group}>
            <Card className="divide-line-soft divide-y overflow-hidden">
              {options
                .filter((option) => option.group === group)
                .map(({ name, description }) => (
                  <Button
                    key={name}
                    variant="bare"
                    className="text-ink h-auto w-full justify-start gap-3 rounded-none px-4 py-3 text-left [&_svg]:size-4.5"
                    onClick={() => onSelect(name)}
                  >
                    <AgentLogo name={name} />
                    <span className="min-w-0 flex-1">
                      <span className="block">{name}</span>{" "}
                      <span className="text-label text-ink-faint font-normal">
                        {description}
                      </span>
                    </span>
                    <ChevronRight className="text-ink-faint shrink-0" />
                  </Button>
                ))}
            </Card>
          </TabsPanel>
        ))}
      </Tabs>
      <PromptCopy
        prompt={setupPrompt(window.location.origin)}
        label="Copy prompt for another agent"
      />
      <Button variant="bare" asChild>
        <a href="/setup.md" target="_blank" rel="noopener noreferrer">
          Step-by-step setup for every client <ArrowUpRight />
        </a>
      </Button>
    </div>
  );
}

function AgentSetup({
  agent,
  connected = false,
}: {
  agent: Agent;
  connected?: boolean;
}) {
  const origin = window.location.origin;
  const link = agentLink(agent, origin);
  const [opened, setOpened] = useState(false);
  const [manual, setManual] = useState(false);
  const label =
    agent === "Claude" || agent === "Cursor" || agent === "VS Code"
      ? "Add to " + agent
      : "Open " + agent;
  return (
    <div className="grid gap-4">
      <p className="text-ink-soft">
        {connected
          ? "Continue in your agent and try a skill on something you're working on."
          : "Your agent can handle setup. Sign in when it asks, then give it a task."}
      </p>
      {link && (
        <Button
          variant="primary"
          onClick={() => {
            window.open(
              link,
              link.startsWith("https:") ? "_blank" : "_self",
              "noopener",
            );
            setOpened(true);
          }}
        >
          {label}
          <ArrowUpRight />
        </Button>
      )}
      {opened && (
        <p className="text-label text-ink-soft">
          Nothing opened? Copy the prompt into your agent, or use the steps
          below.
        </p>
      )}
      <PromptCopy
        prompt={setupPrompt(origin, agent)}
        label="Copy setup prompt"
        primary={!link}
      />
      <details
        open={manual}
        onToggle={(event) => setManual(event.currentTarget.open)}
      >
        <summary className="text-label text-ink-soft cursor-pointer py-1">
          Set up manually
        </summary>
        {manual && (
          <div className="pt-3">
            <ManualSetup agent={agent} connected={connected} />
          </div>
        )}
      </details>
    </div>
  );
}

function ManualSetup({
  agent,
  connected = false,
}: {
  agent: Agent;
  connected?: boolean;
}) {
  const address = window.location.origin + "/mcp";
  const launch = (label: string, url: string) => (
    <Button
      variant={connected ? "default" : "primary"}
      onClick={() =>
        window.open(url, agent === "Cursor" ? "_self" : "_blank", "noopener")
      }
    >
      {label}
      <ArrowUpRight />
    </Button>
  );
  const command = (value: string, prompt = true) => (
    <CommandBlock
      command={value}
      prompt={prompt}
      wrap
      className="[&_code]:wrap-anywhere"
    />
  );
  const steps: Record<Agent, { text: string; action?: ReactNode }[]> = {
    Claude: [
      {
        text: "Add Nimbase in Claude",
        action: launch(
          "Add to Claude",
          "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Nimbase&connectorUrl=" +
            encodeURIComponent(address),
        ),
      },
      { text: "Click Connect, then allow access" },
    ],
    Cursor: [
      {
        text: "Add Nimbase in Cursor",
        action: launch(
          "Add to Cursor",
          "cursor://anysphere.cursor-deeplink/mcp/install?name=nimbase&config=" +
            encodeURIComponent(btoa(JSON.stringify({ url: address }))),
        ),
      },
      { text: "Click Install, then sign in" },
    ],
    ChatGPT: [
      {
        text: "Open Plugins in ChatGPT",
        action: launch("Open ChatGPT", "https://chatgpt.com/plugins"),
      },
      {
        text: "Choose Add custom MCP server and paste",
        action: command(address, false),
      },
      { text: "Create it, then type @Nimbase in a new chat" },
    ],
    "Claude Code": [
      {
        text: "Run this in your terminal",
        action: command(
          "claude mcp add --scope user --transport http nimbase " + address,
        ),
      },
      { text: "In Claude Code, type /mcp, pick nimbase and sign in" },
    ],
    Codex: [
      {
        text: "Run this in your terminal",
        action: command("codex mcp add nimbase --url " + address),
      },
      {
        text: "Sign in and allow access",
        action: command("codex mcp login nimbase"),
      },
    ],
    "VS Code": [
      {
        text: "Add Nimbase in VS Code",
        action: launch(
          "Add to VS Code",
          agentLink("VS Code", window.location.origin)!,
        ),
      },
      { text: "Confirm the server, then sign in and allow access" },
    ],
    "Other agent": [
      {
        text: "Add a remote MCP server with this address",
        action: command(address, false),
      },
      { text: "Sign in and allow access to Nimbase" },
    ],
  };
  return (
    <ol className="grid gap-4">
      {steps[agent].map(({ text, action }, index) => (
        <li key={text} className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className={
              "text-caption mt-0.5 grid size-5 shrink-0 place-items-center rounded-full " +
              (connected
                ? "bg-success-wash text-success"
                : "bg-sub text-ink-soft")
            }
          >
            {connected ? <Check className="size-3" /> : index + 1}
          </span>
          <div className="min-w-0 flex-1">
            <p>{text}</p>
            {action && <div className="mt-2">{action}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function AgentConnection({
  agent,
  onClose,
}: {
  agent: Agent;
  onClose: () => void;
}) {
  const { state, retry } = useConnection(agent);
  const connected = state === "connected";
  const label = agent === "Other agent" ? "your agent" : agent;
  return (
    <>
      <AgentSetup agent={agent} connected={connected} />
      <DialogFooter className="border-line-soft mt-1 gap-3 border-t pt-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <p
            role="status"
            className="text-label text-ink-soft flex items-center gap-2"
          >
            {connected ? (
              <Check
                aria-hidden="true"
                className="text-success size-3.5 shrink-0"
              />
            ) : (
              <span
                aria-hidden="true"
                className={
                  "size-2 shrink-0 rounded-full " +
                  (state === "error"
                    ? "bg-danger"
                    : "bg-ink-faint motion-safe:animate-pulse")
                }
              />
            )}
            {connected
              ? agent === "Other agent"
                ? "Agent connected"
                : agent + " connected"
              : state === "error"
                ? "Can't check right now."
                : "Waiting for " + label + "…"}
          </p>
          {state === "error" && (
            <Button variant="bare" className="text-label" onClick={retry}>
              Retry
            </Button>
          )}
        </div>
        <Button variant={connected ? "primary" : "bare"} onClick={onClose}>
          {connected ? "Done" : "Close"}
        </Button>
      </DialogFooter>
    </>
  );
}

export function AgentChooser() {
  const [agent, setAgent] = useState<Agent>();
  return agent ? (
    <>
      <div className="flex items-center gap-2">
        <IconButton aria-label="Back" onClick={() => setAgent(undefined)}>
          <ArrowLeft />
        </IconButton>
        <h2 className="font-medium">Connect {agent}</h2>
      </div>
      <AgentSetup agent={agent} />
    </>
  ) : (
    <AgentPicker onSelect={setAgent} />
  );
}

export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [agent, setAgent] = useState<Agent>();
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    content.current?.querySelector<HTMLElement>("h2")?.focus();
  }, [agent]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        ref={content}
        title={agent ? "Connect " + agent : "Connect AI"}
        onBack={agent ? () => setAgent(undefined) : undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:w-full max-sm:translate-none max-sm:rounded-b-none max-sm:pb-[max(2.5rem,env(safe-area-inset-bottom))] sm:top-[min(8.25rem,18vh)] sm:translate-y-0"
      >
        {agent ? (
          <AgentConnection key={agent} agent={agent} onClose={onClose} />
        ) : (
          <AgentPicker onSelect={setAgent} />
        )}
      </DialogContent>
    </Dialog>
  );
}
