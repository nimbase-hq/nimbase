import type { LucideIcon } from "lucide-react";

export function Avatar({
  initials,
  icon: Icon,
}:
  { initials: string; icon?: never } | { icon: LucideIcon; initials?: never }) {
  return (
    <span
      aria-hidden="true"
      className="bg-deep text-ink-soft flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-medium"
    >
      {Icon ? <Icon className="size-3.5" /> : initials}
    </span>
  );
}
