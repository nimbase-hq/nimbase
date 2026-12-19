import { X } from "lucide-react";
import { IconButton } from "./icon-button";
import { cn } from "../../lib/cn";

export function EmailChip({
  email,
  invalid,
  remove,
}: {
  email: string;
  invalid: boolean;
  remove: () => void;
}) {
  return (
    <span
      className={cn(
        "rounded-row text-label inline-flex h-6 max-w-full items-center gap-1 pr-1 pl-2",
        invalid ? "bg-danger-wash text-danger" : "bg-sub text-ink",
      )}
    >
      <span className="truncate">{email}</span>
      <IconButton
        aria-label={`Remove ${email}`}
        onClick={remove}
        className={cn(
          "size-4 shrink-0 [&_svg]:size-3",
          invalid ? "text-danger" : "text-ink-faint",
        )}
      >
        <X />
      </IconButton>
    </span>
  );
}
