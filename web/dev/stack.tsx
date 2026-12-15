import { SkillsTable } from "./skills";
import { Needs } from "../components/needs";
import { Details } from "./skill";
import { PreviewShell } from "./preview-shell";
import { Breadcrumb } from "../components/ui/breadcrumb";
import { Button } from "../components/ui/button";
export default function Stack() {
  return (
    <PreviewShell
      active="eng-starter"
      title={<Breadcrumb current={{ label: "eng-starter", mono: true }} />}
    >
      <section className="px-6 py-5">
        <header className="mb-5 flex items-center gap-2">
          <div className="flex-1">
            <h1 className="text-title font-mono font-semibold">eng-starter</h1>
            <p>The six skills every Brackenmoor engineer starts with.</p>
          </div>
          <Button>Add skill</Button>
          <Button variant="primary">Share</Button>
        </header>
        <div className="flex items-start gap-8">
          <div className="min-w-0 flex-1">
            <SkillsTable stack />
          </div>
          <Details>
            <Needs
              needs={[
                {
                  name: "github",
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
                  cli: "linear",
                  usedBy: ["pr-description", "release-checklist"],
                },
                { name: "figma", usedBy: ["onboarding-guide"] },
              ]}
            />
          </Details>
        </div>
      </section>
    </PreviewShell>
  );
}
