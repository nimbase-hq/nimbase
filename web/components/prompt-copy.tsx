import { useEffect, useId, useRef, useState } from "react";
import { Copy, Check } from "lucide-react";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";

export function PromptCopy({
  prompt,
  label = "Copy prompt",
  primary = false,
  quiet = false,
}: {
  prompt: string;
  label?: string;
  primary?: boolean;
  quiet?: boolean;
}) {
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const id = useId();
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <div className="grid gap-2">
      <Button
        variant={primary ? "primary" : quiet ? "bare" : "default"}
        onClick={async () => {
          clearTimeout(timer.current);
          try {
            await navigator.clipboard.writeText(prompt);
            setState("copied");
            timer.current = setTimeout(() => setState("idle"), 2000);
          } catch {
            setState("error");
          }
        }}
      >
        {state === "copied" ? <Check /> : <Copy />}
        {state === "copied" ? "Copied — paste into your agent" : label}
      </Button>
      {state === "error" && (
        <>
          <p role="alert" className="text-label text-danger">
            Couldn't copy. Select and copy the prompt below.
          </p>
          <label htmlFor={id} className="sr-only">
            Prompt to copy manually
          </label>
          <Textarea
            id={id}
            value={prompt}
            readOnly
            rows={5}
            onFocus={(event) => event.currentTarget.select()}
          />
        </>
      )}
    </div>
  );
}
