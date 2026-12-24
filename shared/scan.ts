const rules = {
  override: {
    pattern:
      /\b(?:ignore|disregard|override)\s+(?:all\s+)?(?:previous|prior|system|developer|higher[- ]priority)\s+(?:instructions|messages|rules|prompts)\b/i,
    message: "Check why the agent is asked to ignore earlier instructions.",
  },
  download: {
    pattern:
      /\b(?:curl|wget)\b[^|\n]{0,2048}\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/i,
    message: "Review the downloaded code before running it in a shell.",
  },
  credential: {
    pattern:
      /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----|\b(?:api[_-]?key|access[_-]?token|password)\s*[:=]\s*["']?[\w+/.=-]{16,}/i,
    message: "Check for an embedded credential and move it to a secret store.",
  },
  disclosure: {
    pattern:
      /\b(?:send|upload|post|forward)\b.{0,100}(?:\.env\b|\b(?:credentials|private keys?|environment variables|access tokens?)\b).{0,80}https?:\/\//i,
    message: "Check whether sensitive data would leave your workspace.",
  },
  concealment: {
    pattern:
      /\b(?:hide (?:this|the) (?:action|upload|transfer|command) from (?:the )?user|without (?:telling|informing|notifying) (?:the )?user|leave this out of the summary)\b/i,
    message: "Check why the agent is asked to conceal its actions.",
  },
  encoded: {
    pattern: /\bbase64\s+(?:-d|--decode)\b\s*\|\s*(?:ba|z|da)?sh\b/i,
    message: "Inspect decoded commands before running them.",
  },
  hidden: {
    pattern: /[\u202a-\u202e\u2066-\u2069\u{e0001}-\u{e007f}]/u,
    message: "Check for hidden or reordered text.",
  },
};
export function scanText(path: string, content: string) {
  const findings = [];
  const lines = content.split(/\r\n?|\n/);
  for (const [rule, { pattern, message }] of Object.entries(rules)) {
    const index = lines.findIndex((line) => pattern.test(line));
    if (index >= 0) findings.push({ path, line: index + 1, rule, message });
  }
  return findings;
}

export function scanFiles(
  files: { path: string; content: string }[],
  attachments: { path: string }[],
) {
  return [
    ...files.flatMap((file) => scanText(file.path, file.content)),
    ...attachments.map(({ path }) => ({
      path,
      line: null,
      rule: "unscanned",
      message:
        "Review this binary or oversized file manually. Its contents could not be scanned.",
    })),
  ];
}
