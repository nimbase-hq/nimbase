import type { ComponentProps, ReactNode } from "react";
import { cn } from "../../lib/cn";

export function ListRow({
  leading,
  title,
  meta,
  trailing,
  selected,
  className,
  ...props
}: Omit<ComponentProps<"div">, "title"> & {
  leading?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  trailing?: ReactNode;
  selected?: boolean;
}) {
  return (
    <div
      className={cn(
        "rounded-row flex items-center gap-3 px-2 py-1.5",
        selected && "bg-accent-tint",
        className,
      )}
      {...props}
    >
      {leading}
      <div className="min-w-0 flex-1">
        <div>{title}</div>
        {meta && <div className="text-label text-ink-faint">{meta}</div>}
      </div>
      {trailing}
    </div>
  );
}
