import type { ComponentProps } from "react";
import { cn } from "../../lib/cn";
import { Card } from "./card";
export function DiffBlock({
  file,
  count,
  lines,
  className,
  ...props
}: ComponentProps<typeof Card> & {
  file: string;
  count: string;
  lines: { type: "context" | "add" | "remove" | "hunk"; text: string }[];
}) {
  return (
    <Card className={cn("overflow-hidden font-mono", className)} {...props}>
      <header
        className={cn(
          "border-line-soft text-caption flex h-8.5 items-center",
          "justify-between border-b px-3.5",
        )}
      >
        {file}
        <span className="text-ink-faint">{count}</span>
      </header>
      <div className="text-label text-ink-soft overflow-auto py-1.5 leading-relaxed">
        {lines.map(({ type, text }, i) => (
          <div
            key={i}
            className={cn(
              "flex px-3.5 whitespace-pre-wrap",
              type === "hunk" && "text-ink-faint",
              type === "add" && "bg-success-wash text-success",
              type === "remove" && "bg-danger-wash text-danger",
            )}
          >
            <span className="w-5 shrink-0">
              {type === "add" ? "+" : type === "remove" ? "−" : " "}
            </span>
            <span className="min-w-0 break-words">{text}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}
