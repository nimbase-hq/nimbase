import { useState } from "react";
import { useNavigate } from "react-router";
import { Button } from "../components/ui/button";
import { skills } from "./fixtures";
import { PreviewShell } from "./preview-shell";
import { Card } from "../components/ui/card";
import {
  Table,
  TableHead,
  TableHeaderRow,
  TableCell,
  TableRow,
} from "../components/ui/table";
export function SkillsTable({ stack = false }: { stack?: boolean }) {
  const [showArchived, setShowArchived] = useState(false);
  const rows = stack
    ? [skills[1], skills[3], skills[4], skills[2], skills[6], skills[5]]
    : skills.filter((row) => row.name !== "api-errors" || showArchived);
  return (
    <>
      <Card>
        <Table className="table-fixed [&_td]:truncate">
          <colgroup>
            <col className={stack ? "w-51" : "w-56"} />
            <col />
            {!stack && <col className="w-41" />}
            <col className="w-20" />
            {!stack && <col className="w-49" />}
          </colgroup>
          <thead>
            <TableHeaderRow>
              {(stack
                ? ["Name", "Description", "Version"]
                : [
                    "Name",
                    "Description",
                    "Shared with",
                    "Version",
                    "Last change",
                  ]
              ).map((label) => (
                <TableHead key={label}>{label}</TableHead>
              ))}
            </TableHeaderRow>
          </thead>
          <tbody>
            {rows.map((row) => (
              <TableRow
                key={row.name}
                className={row.name === "api-errors" ? "opacity-60" : undefined}
              >
                <TableCell className="text-label font-mono">
                  {row.name === "code-review" ? (
                    <a href="/preview/skill">{row.name}</a>
                  ) : (
                    row.name
                  )}
                </TableCell>
                <TableCell className="text-ink-soft">
                  {row.name === "pr-description"
                    ? "Deprecated · Use code-review instead."
                    : row.description}
                </TableCell>
                {!stack && <TableCell>{row.shared}</TableCell>}
                <TableCell className="text-label font-mono">
                  {row.version}
                </TableCell>
                {!stack && (
                  <TableCell className="text-label text-ink-faint">
                    {row.changed}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </tbody>
        </Table>
      </Card>
      {!stack && (
        <div className="text-label text-ink-faint mt-3">
          1 archived skill{" "}
          <Button variant="bare" onClick={() => setShowArchived(!showArchived)}>
            {showArchived ? "Hide" : "Show"}
          </Button>
        </div>
      )}
    </>
  );
}
export default function Skills() {
  const navigate = useNavigate();
  return (
    <PreviewShell
      title="Skills"
      action={
        <Button
          variant="primary"
          onClick={() => navigate("/preview/new-skill")}
        >
          New skill
        </Button>
      }
    >
      <div className="p-6">
        <SkillsTable />
      </div>
    </PreviewShell>
  );
}
