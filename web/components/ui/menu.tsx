import type { ComponentProps } from "react";
import { cn } from "../../lib/cn";
import { DropdownMenu as R } from "radix-ui";
import { Check, ChevronDown } from "lucide-react";

export const Menu = R.Root;
export function MenuTrigger({
  children,
  asChild,
  variant = "box",
  className,
  ...props
}: ComponentProps<typeof R.Trigger> & { variant?: "box" | "bare" }) {
  return (
    <R.Trigger
      asChild={asChild}
      className={cn(
        !asChild &&
          cn(
            variant === "box"
              ? "rounded-control bg-surface shadow-ring"
              : "rounded-row text-ink-soft hover:bg-sub hover:text-ink",
            "text-label inline-flex h-7 items-center gap-2 px-2",
          ),
        className,
      )}
      {...props}
    >
      {asChild ? (
        children
      ) : (
        <>
          {children}
          <ChevronDown className="size-3" />
        </>
      )}
    </R.Trigger>
  );
}
export function MenuContent({
  className,
  width = "md",
  ...props
}: ComponentProps<typeof R.Content> & { width?: "sm" | "md" | "lg" }) {
  return (
    <R.Portal>
      <R.Content
        sideOffset={8}
        collisionPadding={12}
        className={cn(
          "rounded-card bg-surface shadow-pop motion-safe:data-[state=open]:animate-menu z-20 p-1.5",
          { sm: "w-40", md: "w-55", lg: "w-65" }[width],
          className,
        )}
        {...props}
      />
    </R.Portal>
  );
}
const item = cn(
  "flex items-center text-(length:--menu-font-size) text-ink gap-2.5 [&>svg]:size-3.75 [&>svg]:text-ink-soft rounded-control",
  "px-2.5 py-2 outline-none data-highlighted:bg-sub",
);
export function MenuItem({
  danger,
  className,
  ...props
}: ComponentProps<typeof R.Item> & { danger?: boolean }) {
  return (
    <R.Item
      className={cn(
        item,
        danger &&
          "text-danger [&>svg]:text-danger data-highlighted:bg-danger-wash",
        className,
      )}
      {...props}
    />
  );
}
export function MenuCheckboxItem({
  className,
  children,
  ...props
}: ComponentProps<typeof R.CheckboxItem>) {
  return (
    <R.CheckboxItem className={cn(item, className)} {...props}>
      {children}
      <Indicator />
    </R.CheckboxItem>
  );
}
export function MenuSeparator({
  className,
  ...props
}: ComponentProps<typeof R.Separator>) {
  return (
    <R.Separator
      className={cn("bg-line-soft my-1.5 h-px", className)}
      {...props}
    />
  );
}

function Indicator() {
  return (
    <R.ItemIndicator className="ml-auto">
      <Check className="size-3.5" />
    </R.ItemIndicator>
  );
}
export const MenuRadioGroup = R.RadioGroup;
export function MenuRadioItem({
  children,
  className,
  ...props
}: ComponentProps<typeof R.RadioItem>) {
  return (
    <R.RadioItem className={cn(item, className)} {...props}>
      {children}
      <Indicator />
    </R.RadioItem>
  );
}
export function MenuLabel({
  className,
  ...props
}: ComponentProps<typeof R.Label>) {
  return (
    <R.Label
      className={cn(
        "px-2.5 py-2 text-(length:--menu-font-size) font-medium",
        className,
      )}
      {...props}
    />
  );
}
export function MenuCaption({
  className,
  ...props
}: ComponentProps<typeof R.Label>) {
  return (
    <R.Label
      className={cn(
        "text-caption text-ink-faint px-2.5 pt-1.75 pb-1",
        className,
      )}
      {...props}
    />
  );
}
