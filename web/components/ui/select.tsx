import { cn } from "../../lib/cn";
import { Menu, MenuCheckboxItem, MenuContent, MenuTrigger } from "./menu";

export function Select({
  value,
  onChange,
  options,
  prefix,
  size = "sm",
  className,
  ...trigger
}: {
  prefix?: string;
  size?: "sm" | "md";
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  "aria-label": string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Menu>
      <MenuTrigger
        {...trigger}
        className={cn(size === "md" && "h-8", className)}
      >
        {prefix && <span className="text-ink-faint">{prefix}</span>}
        {options.find((option) => option.value === value)?.label}
      </MenuTrigger>
      <MenuContent width="sm">
        {options.map((option) => (
          <MenuCheckboxItem
            key={option.value}
            checked={option.value === value}
            onSelect={() => onChange(option.value)}
          >
            {option.label}
          </MenuCheckboxItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
