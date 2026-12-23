import { Button } from "../components/ui/button";
import { useNavigate, useParams } from "react-router";
import { useState } from "react";
import { EmptySkills } from "../components/empty-skills";
import { ZipImport } from "../components/zip-import";
import { ImportSkill } from "../components/import-skill";
import { PreviewShell } from "./preview-shell";
import type { ArchiveSkill } from "../lib/skill-archive";

const rows: ArchiveSkill[] = [
  "release-notes",
  "pr-description",
  "bug-triage",
  "standup-summary",
  "db-migration",
  "incident-report",
  "code-review",
  "changelog",
]
  .sort()
  .map((name) => {
    const checked = !["code-review", "changelog"].includes(name);
    return {
      folder: name,
      name,
      checked,
      status: checked ? "New" : "Name taken",
      files: [],
    };
  });
export default function EmptyPreview() {
  const { state } = useParams(),
    navigate = useNavigate();
  const [github, setGithub] = useState(false);
  return (
    <PreviewShell title="Skills">
      <EmptySkills
        bring={() => navigate("/preview/skills/upload")}
        create={
          <Button onClick={() => navigate("/preview/new-skill")}>
            New skill
          </Button>
        }
        github={() => setGithub(true)}
      />
      {state === "upload" && (
        <ZipImport
          saveSkill={async () => {}}
          initial={{ filename: "my-skills.zip", rows }}
          visible={[]}
          saved={() => {}}
          close={() => navigate("/preview/skills/empty")}
        />
      )}
      {github && (
        <ImportSkill saved={() => {}} close={() => setGithub(false)} />
      )}
    </PreviewShell>
  );
}
