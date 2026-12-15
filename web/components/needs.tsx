import { Link } from "react-router";
import type { z } from "zod";
import type { need } from "../../shared/skills";

type Need = z.infer<typeof need> & { usedBy?: string[] };

export function Needs({ needs }: { needs: Need[] }) {
  if (!needs.length) return null;
  return (
    <section className="min-w-0">
      <h2 className="text-caption text-ink-faint font-medium">Needs</h2>
      <ul className="mt-2 grid gap-4">
        {needs.map(({ name, description, mcp, cli, usedBy }) => (
          <li key={name} className="min-w-0">
            <p className="text-body text-ink font-mono font-medium break-words">
              {name}
            </p>
            {description && (
              <p className="text-body text-ink-soft mt-0.5 break-words">
                {description}
              </p>
            )}
            {mcp || cli || usedBy?.length ? (
              <dl className="text-caption text-ink-faint mt-1.5 grid grid-cols-[3.5rem_minmax(0,1fr)] gap-y-0.5">
                {mcp && (
                  <>
                    <dt>MCP</dt>
                    <dd
                      className="text-label text-ink-soft truncate font-mono"
                      title={mcp}
                    >
                      {mcp}
                    </dd>
                  </>
                )}
                {cli && (
                  <>
                    <dt>{mcp ? "or CLI" : "CLI"}</dt>
                    <dd
                      className="text-label text-ink-soft truncate font-mono"
                      title={cli}
                    >
                      {cli}
                    </dd>
                  </>
                )}
                {usedBy && (
                  <>
                    <dt>Used by</dt>
                    <dd className="text-label text-ink-soft font-mono">
                      {usedBy.map((skill, i) => (
                        <span key={skill}>
                          <Link
                            className="whitespace-nowrap hover:underline"
                            to={"/skills/" + skill}
                          >
                            {skill}
                          </Link>
                          {i < usedBy.length - 1 && ", "}
                        </span>
                      ))}
                    </dd>
                  </>
                )}
              </dl>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
