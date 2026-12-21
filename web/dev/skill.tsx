import { Needs } from "../components/needs";
import { DeprecateDialog, RetirementNotice, SkillMenu } from "../pages/skill";
import { Tag } from "../components/ui/tag";
import { VersionChoice } from "../components/skill-editor";
import { Dialog, DialogContent, DialogFooter } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { nextVersion, bump as bumpSchema } from "../../shared/skills";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { PreviewShell } from "./preview-shell";
import { access, skills } from "./fixtures";
import { Breadcrumb } from "../components/ui/breadcrumb";
import { Button } from "../components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsPanel } from "../components/ui/tabs";
import { Card } from "../components/ui/card";
import { ListRow } from "../components/ui/list-row";
export function Details({ children }: { children?: ReactNode }) {
  return (
    <aside className="w-75 max-w-full space-y-6">
      {children}
      <section>
        <h2 className="text-caption text-ink-faint font-medium">Shared with</h2>
        {access.map(([name, level]) => (
          <ListRow
            key={name}
            className="-mx-2"
            title={name}
            trailing={
              <span className="text-label text-ink-faint">{level}</span>
            }
          />
        ))}
      </section>
    </aside>
  );
}
export function SkillPage({
  history = false,
  children,
}: {
  history?: boolean;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const [state, setState] = useState<"active" | "deprecated" | "archived">(
    "active",
  );
  const [dialog, setDialog] = useState<"edit" | "deprecate" | null>(null);
  const [reason, setReason] = useState("");
  const [replacement, setReplacement] = useState("");
  const [version, setVersion] = useState("0.1.12");
  const [bump, setBump] = useState("patch");
  const [changedAt, setChangedAt] = useState("");
  const change = (next: typeof state) => {
    setState(next);
    setChangedAt(new Date().toISOString());
    setDialog(null);
  };

  return (
    <PreviewShell
      title={
        <Breadcrumb
          parents={[{ href: "/preview/skills", label: "Skills" }]}
          current={{ label: "code-review", mono: true }}
        />
      }
    >
      <div className="px-6 pt-5">
        <header className="mb-3 flex items-center gap-3">
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <h1 className="text-title font-mono font-semibold">
                code-review
              </h1>
              {state !== "active" && (
                <Tag>{state === "archived" ? "Archived" : "Deprecated"}</Tag>
              )}
            </div>
            <p>{skills[1].description}</p>
            <p className="text-label text-ink-faint">
              v{version} · {skills[1].changed}
            </p>
          </div>
          {state !== "archived" && (
            <>
              <Button
                onClick={() => {
                  setBump("patch");
                  setDialog("edit");
                }}
              >
                Edit
              </Button>
              <Button
                variant="primary"
                onClick={() => navigate("/preview/share")}
              >
                Share
              </Button>
            </>
          )}
          <SkillMenu
            download="data:text/plain,Review"
            deprecate={
              state === "active" ? () => setDialog("deprecate") : undefined
            }
            archive={
              state !== "archived" ? () => change("archived") : undefined
            }
            remove={() => navigate("/preview/skills")}
          />
        </header>
        {state !== "active" && (
          <RetirementNotice
            data={{
              state,
              reason,
              replacement: state === "deprecated" ? replacement : null,
              stateChangedAt: changedAt,
              stateChangedBy: "You",
            }}
            restore={() => change("active")}
          />
        )}
        {dialog === "deprecate" && (
          <DeprecateDialog
            name="code-review"
            choices={skills
              .map((s) => s.name)
              .filter((n) => n !== "code-review")}
            close={() => setDialog(null)}
            submit={(note, skill) => {
              setReason(note);
              setReplacement(skill);
              change("deprecated");
            }}
          />
        )}
        {dialog === "edit" && (
          <Dialog open onOpenChange={() => setDialog(null)}>
            <DialogContent title="Edit skill">
              <label className="grid gap-1.5">
                Description
                <Input defaultValue={skills[1].description} />
              </label>
              <label className="grid gap-1.5">
                Instructions
                <Textarea
                  rows={8}
                  defaultValue="Read the ticket, then review the changes."
                />
              </label>
              <label className="grid gap-1.5">
                What changed
                <Input />
              </label>
              <DialogFooter className="justify-end gap-2">
                <VersionChoice
                  version={version}
                  bump={bump}
                  setBump={setBump}
                />
                <Button variant="bare" onClick={() => setDialog(null)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    setVersion(nextVersion(version, bumpSchema.parse(bump)));
                    setDialog(null);
                  }}
                >
                  Save
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}

        <Tabs
          value={history ? "History" : "Files"}
          onValueChange={(v) =>
            navigate(
              v === "History" ? "/preview/skill-history" : "/preview/skill",
            )
          }
        >
          <TabsList>
            <TabsTrigger value="Files">Files</TabsTrigger>
            <TabsTrigger value="History">History</TabsTrigger>
          </TabsList>
          <TabsPanel value={history ? "History" : "Files"} className="py-5">
            {children}
          </TabsPanel>
        </Tabs>
      </div>
    </PreviewShell>
  );
}
export default function Skill() {
  return (
    <SkillPage>
      <div className="flex flex-col items-start gap-6 lg:flex-row">
        <nav
          aria-label="Files"
          className="text-label w-46 space-y-0.5 font-mono"
        >
          {["SKILL.md", "checklist.md", "examples/", "good-review.md"].map(
            (file, i) => (
              <div
                key={file}
                aria-current={i === 0 ? "page" : undefined}
                className={
                  [
                    "bg-accent-tint rounded-row h-7 content-center px-2",
                    "h-7 content-center px-2",
                    "text-ink-faint h-7 content-center px-2",
                    "h-7 content-center pl-5",
                  ][i]
                }
              >
                {file}
              </div>
            ),
          )}
        </nav>
        <Card className="min-w-0 flex-1">
          <article className="space-y-1.5 px-6 pt-5 pb-6 leading-relaxed">
            <h2 className="text-title font-semibold">Code review</h2>
            <p>Read the whole diff once before you comment.</p>
            <h3 className="mt-5 font-semibold">Steps</h3>
            <ol className="list-decimal pl-5">
              <li>Run the tests before reading the diff.</li>
              <li>Check naming, then error handling, then style.</li>
              <li>Flag any change that touches billing.</li>
              <li>Leave one summary comment, not twenty.</li>
            </ol>
            <h3 className="mt-5 font-semibold">Ask a person when</h3>
            <ul className="list-disc pl-5">
              <li>The change touches payments or sign-in.</li>
              <li>The tests fail for a reason you cannot see.</li>
            </ul>
            <p>
              The full list is in{" "}
              <code className="rounded-tag bg-sub px-1">checklist.md</code>.
            </p>
          </article>
        </Card>
        <Details>
          <Needs
            needs={[
              {
                name: "linear",
                description: "Reads and updates issues",
                mcp: "https://mcp.linear.app/mcp",
              },
              {
                name: "github",
                description: "Opens the release pull request",
                mcp: "https://code.example/mcp",
                cli: "gh",
              },
              { name: "deploy-cli", cli: "deployctl" },
            ]}
          />
        </Details>
      </div>
    </SkillPage>
  );
}
