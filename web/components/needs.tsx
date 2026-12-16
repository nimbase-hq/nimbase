import { useEffect, useId, useRef, useState } from "react";
import { SquareTerminal } from "lucide-react";
import { Link } from "react-router";
import type { z } from "zod";
import type { need } from "../../shared/skills";
import { GitHubMark } from "./ui/github-mark";
import { LinearMark } from "./ui/linear-mark";
import { Button } from "./ui/button";
import { Tag } from "./ui/tag";

type Need = z.infer<typeof need> & { usedBy?: string[] };

const marks = new Map([
  ["github", GitHubMark],
  ["linear", LinearMark],
]);

export function Needs({ needs }: { needs: Need[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (open === null) return;
    function outside(event: PointerEvent) {
      if (!row.current?.contains(event.target as Node)) setOpen(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      const trigger = row.current?.querySelector<HTMLButtonElement>(
        'button[aria-expanded="true"]',
      );
      if (row.current?.contains(document.activeElement)) trigger?.focus();
      setOpen(null);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  if (!needs.length) return null;
  return (
    <section className="min-w-0">
      <h2 className="text-caption text-ink-faint font-medium">Needs</h2>
      <div
        ref={row}
        className="relative mt-2 flex flex-wrap gap-1.5"
        onPointerLeave={() => {
          if (!row.current?.contains(document.activeElement)) setOpen(null);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setOpen(null);
        }}
      >
        {needs.map(({ name, description, mcp, cli, usedBy }, index) => {
          const Mark = marks.get(name.toLowerCase()) ?? SquareTerminal;
          const expanded = open === name;
          const cardId = id + "-" + index;
          return (
            <div key={name} className="max-w-full">
              <Button
                variant="bare"
                aria-label={
                  usedBy
                    ? name +
                      ", used by " +
                      usedBy.length +
                      (usedBy.length === 1 ? " skill" : " skills")
                    : undefined
                }
                aria-expanded={expanded}
                aria-controls={expanded ? cardId : undefined}
                onPointerEnter={(event) => {
                  if (event.pointerType !== "touch") setOpen(name);
                }}
                onFocus={() => setOpen(name)}
                onClick={() => setOpen(name)}
                className="border-line text-label text-ink aria-expanded:bg-sub inline-flex h-[26px] max-w-full items-center gap-1.5 rounded-md border px-2 font-mono [&_svg]:size-3.5 [&_svg]:shrink-0"
              >
                <Mark />
                <span className="truncate">{name}</span>
                {usedBy && (
                  <span className="text-ink-faint">{usedBy.length}</span>
                )}
              </Button>
              {expanded && (
                <div
                  id={cardId}
                  className="absolute top-full left-0 z-20 w-[270px] max-w-full pt-1"
                >
                  <div className="border-line bg-surface text-label text-ink-soft grid gap-1.5 rounded-[10px] border p-3 shadow-lg">
                    {description && (
                      <p className="text-ink wrap-anywhere">{description}</p>
                    )}
                    {Object.entries({ MCP: mcp, CLI: cli }).map(
                      ([label, value]) =>
                        value && (
                          <div
                            key={label}
                            className="flex min-w-0 items-center gap-2"
                          >
                            <Tag>{label}</Tag>
                            <span className="truncate font-mono" title={value}>
                              {value}
                            </span>
                          </div>
                        ),
                    )}
                    {mcp && cli && (
                      <p className="text-caption text-ink-faint">
                        Either works.
                      </p>
                    )}
                    {!!usedBy?.length && (
                      <div>
                        <p className="text-caption text-ink-faint">Used by</p>
                        <p className="font-mono wrap-anywhere">
                          {usedBy.map((skill, i) => (
                            <span key={skill}>
                              {i > 0 && ", "}
                              <Link
                                className="hover:underline"
                                to={"/skills/" + skill}
                              >
                                {skill}
                              </Link>
                            </span>
                          ))}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
