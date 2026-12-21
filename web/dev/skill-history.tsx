import { SkillPage } from "./skill";
import { versions } from "./fixtures";
import { ListRow } from "../components/ui/list-row";
import { Button } from "../components/ui/button";
import { Tag } from "../components/ui/tag";
import { DiffBlock } from "../components/ui/diff-block";
export default function History() {
  return (
    <SkillPage history>
      <div className="flex items-start gap-8">
        <section className="w-100">
          <h2 className="text-caption text-ink-faint px-2 font-medium">
            Versions
          </h2>
          {versions.map(({ title, meta }, i) => (
            <ListRow
              key={title}
              title={title}
              meta={meta}
              selected={i === 0}
              trailing={
                i === 0 && (
                  <>
                    <Tag tone="accent">Live</Tag>
                    <Button>Undo</Button>
                  </>
                )
              }
            />
          ))}
        </section>
        <section className="min-w-0 flex-1 space-y-3">
          <h2 className="text-caption text-ink-faint flex justify-between font-medium">
            v0.1.12 compared with v0.1.11
            <span className="text-label text-ink-faint">2 files changed</span>
          </h2>
          <DiffBlock
            file="SKILL.md"
            count="1 line changed"
            lines={[
              { type: "context", text: "## Steps" },
              {
                type: "context",
                text: "1. Run the tests before reading the diff.",
              },
              { type: "remove", text: "2. Check style, then naming." },
              {
                type: "add",
                text: "2. Check naming, then error handling, then style.",
              },
              {
                type: "context",
                text: "3. Flag any change that touches billing.",
              },
              {
                type: "context",
                text: "4. Leave one summary comment, not twenty.",
              },
            ]}
          />
          <DiffBlock
            file="checklist.md"
            count="2 lines added"
            lines={[
              { type: "context", text: "## Error handling" },
              { type: "context", text: "- Retries have a limit." },
              {
                type: "add",
                text: "- Every new error has a message a person can act on.",
              },
              { type: "add", text: "- No empty catch blocks." },
            ]}
          />
        </section>
      </div>
    </SkillPage>
  );
}
