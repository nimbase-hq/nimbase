import { useState } from "react";
import type { ComponentProps } from "react";
import { cn } from "../../lib/cn";
import { ToggleGroup as R } from "radix-ui";

export function Segmented({
  options,
  value,
  defaultValue,
  className,
  onValueChange,
  ...props
}: Omit<
  Extract<ComponentProps<typeof R.Root>, { type: "single" }>,
  "type" | "children"
> & { options: readonly string[] }) {
  const [selection, setSelection] = useState(defaultValue ?? options[0] ?? "");
  return (
    <R.Root
      type="single"
      value={value ?? selection}
      className={cn(
        "text-label font-medium",
        "rounded-track bg-deep inline-flex min-h-8 gap-0.5 p-0.75",
        className,
      )}
      onValueChange={(value) => {
        if (!value) return;
        setSelection(value);
        onValueChange?.(value);
      }}
      {...props}
    >
      {options.map((option) => (
        <R.Item
          key={option}
          value={option}
          className={cn(
            "rounded-row text-ink-soft data-[state=on]:bg-surface",
            "data-[state=on]:text-ink data-[state=on]:shadow-ring px-2.5 max-sm:px-2",
          )}
        >
          {option}
        </R.Item>
      ))}
    </R.Root>
  );
}
