import { useState } from "react";
import { Tag } from "../components/ui/tag";
import { PluginFiles, HeldNotice } from "../components/plugin-files";
import { Segmented } from "../components/ui/segmented";
import { SkillsTable } from "./skills";
import { Needs } from "../components/needs";
import { Details } from "./skill";
import { PreviewShell } from "./preview-shell";
import { Breadcrumb } from "../components/ui/breadcrumb";
import { Button } from "../components/ui/button";
export default function Stack() {
  const [held, setHeld] = useState(true),
    [accepted, setAccepted] = useState(false);
  const fixture: Record<string, string> = { "hooks/start.sh": "printf ready" };
  if (accepted) fixture["hooks/finish.sh"] = "printf finished";
  const paths = Object.keys(fixture);
  return (
    <PreviewShell
      active="eng-starter"
      title={<Breadcrumb current={{ label: "eng-starter", mono: true }} />}
    >
      <section className="px-6 py-5">
        <header className="mb-5 flex items-center gap-2">
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <h1 className="text-title font-mono font-semibold">
                eng-starter
              </h1>
              <span
                id="agent-label"
                className="border-line-soft text-label text-ink-faint border-l pl-2"
              >
                Used by my agents
              </span>
              <Segmented
                aria-labelledby="agent-label"
                options={["On", "Off"]}
                className="h-6"
              />
              <Tag>Runs code</Tag>
            </div>
            <p>The six skills every Brackenmoor engineer starts with.</p>
          </div>
          <Button>Add skill</Button>
          <Button variant="primary">Share</Button>
        </header>
        <div className="flex flex-col items-start gap-8 lg:flex-row">
          <div className="min-w-0 flex-1">
            {held && (
              <HeldNotice admin changes={["Added hooks/finish.sh"]}>
                <Button onClick={() => setHeld(false)}>Keep current</Button>
                <Button
                  onClick={() => {
                    setAccepted(true);
                    setHeld(false);
                  }}
                >
                  Accept
                </Button>
              </HeldNotice>
            )}
            <SkillsTable stack />
            <PluginFiles
              source="stacks/eng-starter"
              fixture={fixture}
              summary={{
                paths,
                agents: 0,
                commands: 0,
                rules: 0,
                other: 0,
                hooks: paths.length,
                hasHooks: true,
                running: {
                  description: accepted ? "2 hooks" : "1 hook",
                  summary: [{ label: "hook", paths }],
                  fingerprint: "preview",
                },
              }}
              allowed="Allowed by Fern Vale on 3 Dec."
            />
          </div>
          <Details>
            <Needs
              needs={[
                {
                  name: "github",
                  mcp: "https://code.example/mcp",
                  cli: "gh",
                  usedBy: [
                    "code-review",
                    "pr-description",
                    "release-checklist",
                  ],
                },
                {
                  name: "linear",
                  mcp: "https://mcp.linear.app/mcp",
                  usedBy: ["pr-description", "release-checklist"],
                },
                {
                  name: "deploy-cli",
                  cli: "deployctl",
                  usedBy: ["onboarding-guide"],
                },
              ]}
            />
          </Details>
        </div>
      </section>
    </PreviewShell>
  );
}
