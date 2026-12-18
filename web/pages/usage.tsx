import { Button } from "../components/ui/button";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { z } from "zod";
import { usage, workspaceUsage, skillList } from "../../shared/skills";
import { ago, useResource } from "../lib/api";
import {
  Table,
  TableHead,
  TableCell,
  TableRow,
  TableHeaderRow,
} from "../components/ui/table";
import { PageHeader } from "../components/page-header";
import { Select } from "../components/ui/select";
import { Card } from "../components/ui/card";
import { IconButton } from "../components/ui/icon-button";

type Row = z.infer<typeof skillList>[number];
export function sortedUses<T extends Pick<Row, "uses">>(
  rows: T[],
  direction: number,
) {
  return direction
    ? [...rows].sort((a, b) => direction * ((a.uses ?? 0) - (b.uses ?? 0)))
    : rows;
}
export function UsesHeader({
  direction,
  change,
  label = "30d uses",
  natural = -1,
  align = "right",
}: {
  direction: number;
  change: (direction: number) => void;
  label?: string;
  natural?: number;
  align?: "left" | "right";
}) {
  return (
    <TableHead
      className={
        align === "right" ? "text-right whitespace-nowrap" : "whitespace-nowrap"
      }
      aria-sort={
        direction < 0 ? "descending" : direction > 0 ? "ascending" : "none"
      }
    >
      <Button
        variant="bare"
        className={`text-caption h-auto px-0 hover:bg-transparent ${direction ? "text-ink" : "text-ink-faint"}`}
        onClick={() => change(direction ? -direction : natural)}
      >
        {label}
        {direction === 0 ? "" : direction < 0 ? " ↓" : " ↑"}
      </Button>
    </TableHead>
  );
}
export function UsageCells({ row }: { row: Pick<Row, "uses" | "lastUsed"> }) {
  return (
    <>
      <TableCell
        className={
          "text-right tabular-nums " + (row.uses ? "" : "text-ink-faint")
        }
      >
        {row.uses ?? 0}
      </TableCell>
      <TableCell className="text-ink-faint whitespace-nowrap">
        {row.lastUsed ? ago(row.lastUsed) : "Never"}
      </TableCell>
    </>
  );
}
const chartDate = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const note = (
  <p className="text-caption text-ink-faint">
    Copies used from files on a laptop are not counted.
  </p>
);
function BreakdownRows({ rows }: { rows: z.infer<typeof usage>["byAgent"] }) {
  const max = Math.max(1, ...rows.map((row) => row.uses));
  return (
    <div className="grid gap-3">
      {rows.map((r, i) => (
        <div
          key={i}
          className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_3rem] items-center gap-2"
        >
          <span className="break-words">{r.name}</span>
          <span aria-hidden="true" className="bg-deep h-1.5 rounded-full">
            <span
              className="bg-ink-faint block h-full rounded-full"
              style={{ width: (100 * r.uses) / max + "%" }}
            />
          </span>
          <span className="text-right tabular-nums">{r.uses}</span>
        </div>
      ))}
    </div>
  );
}
function Breakdown({
  title,
  rows,
}: {
  title: string;
  rows: z.infer<typeof usage>["byAgent"];
}) {
  return (
    <section>
      <h3 className={caption}>{title}</h3>
      <Card className="p-4">
        <BreakdownRows rows={rows} />
      </Card>
    </section>
  );
}
function Stat({ value, label }: { value: string | number; label: string }) {
  return (
    <div>
      <strong className="text-title font-semibold tabular-nums">{value}</strong>
      <div className="text-label text-ink-faint">{label}</div>
    </div>
  );
}
export function SkillUsage({ data }: { data: z.infer<typeof usage> }) {
  const people = data.byPerson ?? [];
  const max = Math.max(1, ...people.map((person) => person.uses));
  return (
    <Card className="text-ink mt-6 grid gap-4 p-4">
      <div>
        <p>
          {data.total || "No"} {data.total === 1 ? "use" : "uses"} in the last
          30 days
        </p>
        <p className="text-caption text-ink-faint mt-1">
          {data.lastUsed ? "Last used " + ago(data.lastUsed) : "Never used"}
        </p>
      </div>
      {data.total > 0 && (
        <section>
          <h3 className="text-caption text-ink-faint mb-1">By agent</h3>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {data.byAgent.map((agent) => (
              <span key={agent.name} className="inline-flex gap-1">
                {agent.name}
                <span className="text-ink-faint tabular-nums">
                  {agent.uses}
                </span>
              </span>
            ))}
          </div>
        </section>
      )}
      {data.total > 0 && people.length > 0 && (
        <section className="border-line-soft border-t pt-3">
          <div className="text-caption text-ink-faint mb-1 flex justify-between">
            <h3>By person</h3>
            <span>Admins only</span>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2">
            {people.map((person, index) => (
              <div
                key={index}
                className="col-span-full grid grid-cols-subgrid items-center"
              >
                <span className="break-words">{person.name}</span>
                <Meter small share={person.uses / max} />
                <span className="text-right tabular-nums">{person.uses}</span>
              </div>
            ))}
          </div>
        </section>
      )}
      {note}
    </Card>
  );
}
type View = "Top skills" | "All skills" | "Unused";
type Report = z.infer<typeof workspaceUsage>;
const pageSize = 20;
const caption = "text-label text-ink-faint mb-2";
const linkStyle =
  "text-accent text-label h-auto rounded-none px-0 font-normal hover:bg-transparent hover:underline";

function Meter({ share, small = false }: { share: number; small?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={`bg-deep rounded-full ${small ? "h-1" : "h-1.5"}`}
    >
      <div
        className={`h-full rounded-full ${small ? "bg-ink-faint" : "bg-ink-soft"}`}
        style={{ width: share * 100 + "%" }}
      />
    </div>
  );
}

function SummaryCard({
  value,
  label,
  share,
  children,
}: {
  value: string | number;
  label: string;
  share?: number;
  children: ReactNode;
}) {
  return (
    <Card className="flex flex-col gap-4 p-5">
      <Stat value={value} label={label} />
      <div className="mt-auto grid gap-2">
        {share === undefined ? (
          <div className="h-1.5" />
        ) : (
          <Meter share={share} />
        )}
        <div className="text-label text-ink-soft min-h-4">{children}</div>
      </div>
    </Card>
  );
}

function DailyChart({ days }: Pick<Report, "days">) {
  const max = Math.max(0, ...days.map((d) => d.uses));
  const ticks = Array.from({ length: Math.min(5, days.length) }, (_, i) =>
    Math.round(
      (i * (days.length - 1)) / Math.max(1, Math.min(4, days.length - 1)),
    ),
  );
  return (
    <section>
      <h2 className={caption}>Uses per day</h2>
      <Card
        aria-label="Daily uses"
        role="img"
        className="text-caption text-ink-faint grid grid-cols-[2rem_minmax(0,1fr)] gap-x-2 p-5"
      >
        <div className="flex flex-col justify-between text-right">
          <span>{max}</span>
          <span>0</span>
        </div>
        <div className="border-line flex h-30 items-end gap-0.5 border-t border-dashed">
          {days.map((d) => (
            <span
              key={d.day}
              title={d.day + " · " + d.uses}
              className={`min-w-0 flex-1 rounded-t-[2px] ${d.uses ? "bg-ink-faint" : "bg-deep"}`}
              style={{ height: d.uses ? (100 * d.uses) / max + "%" : 2 }}
            />
          ))}
        </div>
        <div className="col-start-2 mt-1 flex justify-between">
          {ticks.map((i) => (
            <span key={i}>
              {i === days.length - 1
                ? "Today"
                : chartDate.format(new Date(days[i].day))}
            </span>
          ))}
        </div>
      </Card>
    </section>
  );
}

function UsageTable({
  data,
  view,
  change,
}: {
  data: Report;
  view: View;
  change: (view: View) => void;
}) {
  const [direction, sort] = useState(-1);
  const [page, setPage] = useState(0);
  const rows =
    view === "Unused"
      ? data.unused
      : view === "Top skills"
        ? data.topSkills.slice(0, 8)
        : [...data.topSkills, ...data.unused];
  const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * pageSize;
  const end = Math.min(start + pageSize, rows.length);
  return (
    <section>
      <h2 className={caption}>{view}</h2>
      <Card className="overflow-x-auto">
        <Table className="min-w-80 table-fixed">
          <colgroup>
            <col className="w-[28%]" />
            <col />
            <col className="w-16" />
            <col className="w-28" />
          </colgroup>
          <thead>
            <TableHeaderRow>
              <TableHead>Skill</TableHead>
              <TableHead />
              <UsesHeader
                direction={direction}
                change={(value) => {
                  sort(value);
                  setPage(0);
                }}
                label="Uses"
              />
              <TableHead>Last used</TableHead>
            </TableHeaderRow>
          </thead>
          <tbody>
            {sortedUses(rows, direction)
              .slice(start, end)
              .map((r) => (
                <TableRow key={r.name}>
                  <TableCell className="truncate font-mono">
                    <Link to={"/skills/" + r.name}>{r.name}</Link>
                  </TableCell>
                  <TableCell>
                    <Meter
                      small
                      share={(r.uses ?? 0) / (data.topSkills[0]?.uses || 1)}
                    />
                  </TableCell>
                  <UsageCells row={r.uses ? r : { ...r, lastUsed: null }} />
                </TableRow>
              ))}
          </tbody>
        </Table>
        {rows.length > pageSize && (
          <nav
            aria-label="Skills pagination"
            className="border-line-soft flex items-center justify-between border-t px-3 py-2"
          >
            <span
              className="text-caption text-ink-faint tabular-nums"
              role="status"
            >
              {start + 1}–{end} of {rows.length}
            </span>
            <div className="flex gap-1">
              <IconButton
                aria-label="Previous page"
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                <ChevronLeft />
              </IconButton>
              <IconButton
                aria-label="Next page"
                disabled={currentPage === lastPage}
                onClick={() => setPage(currentPage + 1)}
              >
                <ChevronRight />
              </IconButton>
            </div>
          </nav>
        )}
      </Card>
      <Button
        variant="bare"
        className={linkStyle + " mt-2"}
        onClick={() =>
          change(view === "Top skills" ? "All skills" : "Top skills")
        }
      >
        {view === "Top skills"
          ? "All " + data.visibleSkills + " skills"
          : "Top skills"}
      </Button>
    </section>
  );
}
export function Usage() {
  const [days, setDays] = useState("30");
  const { data, error } = useResource("usage?window=" + days, workspaceUsage);
  const [view, setView] = useState<View>("Top skills");
  const average = Math.round((data?.total ?? 0) / Number(days));
  const person = data?.byPerson?.[0];
  const agent = data?.byAgent[0];
  const personShare = (person?.uses ?? 0) / (data?.total || 1);
  const agentShare = (agent?.uses ?? 0) / (data?.total || 1);
  return (
    <>
      <PageHeader
        actions={
          <Select
            aria-label="Time window"
            className="h-8"
            value={days}
            onChange={setDays}
            options={["7", "30", "90"].map((value) => ({
              value,
              label: "Last " + value + " days",
            }))}
          />
        }
      >
        Usage
      </PageHeader>
      <div className="p-6">
        {error ||
          (data &&
            (!data.lastUsed ? (
              <Card className="grid h-60 place-content-center text-center">
                <h2>No uses yet</h2>
                <p className="text-ink-faint">
                  Uses show here once a connected agent uses a skill.
                </p>
                {note}
              </Card>
            ) : (
              <>
                <div
                  className={`mb-8 grid grid-cols-2 gap-4 ${data.people === undefined ? "md:grid-cols-3" : "md:grid-cols-4"}`}
                >
                  <SummaryCard label="Uses" value={data.total.toLocaleString()}>
                    {average
                      ? "About " + average + " a day"
                      : "Last used " + ago(data.lastUsed)}
                  </SummaryCard>
                  <SummaryCard
                    label="Skills used"
                    value={data.skillsUsed + " of " + data.visibleSkills}
                    share={data.skillsUsed / (data.visibleSkills || 1)}
                  >
                    {data.visibleSkills > data.skillsUsed && (
                      <Button
                        className={linkStyle}
                        variant="bare"
                        onClick={() => setView("Unused")}
                      >
                        {data.visibleSkills - data.skillsUsed} unused
                      </Button>
                    )}
                  </SummaryCard>
                  {data.people !== undefined && (
                    <SummaryCard
                      label="People"
                      value={data.people}
                      share={personShare}
                    >
                      {person &&
                        (data.people === 1
                          ? person.name
                          : "Top: " +
                            person.name +
                            ", " +
                            Math.round(100 * personShare) +
                            "%")}
                    </SummaryCard>
                  )}
                  <SummaryCard
                    label="Top agent"
                    value={agent?.name ?? "—"}
                    share={agentShare}
                  >
                    {agent &&
                      (agentShare === 1
                        ? "All uses"
                        : Math.round(100 * agentShare) + "% of uses")}
                  </SummaryCard>
                </div>
                <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
                  <div className="grid min-w-0 content-start gap-6">
                    <DailyChart days={data.days} />
                    <UsageTable
                      key={view + days}
                      data={data}
                      view={view}
                      change={setView}
                    />
                  </div>
                  <aside className="grid content-start gap-6">
                    <Breakdown title="By agent" rows={data.byAgent} />
                    {data.people !== undefined && (
                      <Breakdown title="By person" rows={data.byPerson ?? []} />
                    )}
                    {note}
                  </aside>
                </div>
              </>
            )))}
      </div>
    </>
  );
}
