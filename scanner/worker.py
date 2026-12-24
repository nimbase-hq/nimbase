import json
import logging
import os
import signal
import socketserver
import tempfile
from pathlib import Path

from skill_scanner import SkillScanner
from skill_scanner.core.analyzer_factory import build_analyzers
from skill_scanner.core.scan_policy import ScanPolicy

logging.disable(logging.CRITICAL)
policy = ScanPolicy.default()
scanner = SkillScanner(policy=policy, analyzers=build_analyzers(policy, use_behavioral=True))
address = Path("/run/nimbase/scan.sock")


def scan(files):
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        for file in files:
            path = Path(file["path"])
            if path.is_absolute() or ".." in path.parts:
                raise ValueError()
            target = root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("x", encoding="utf-8") as stream:
                stream.write(file["content"])
            if file.get("executable"):
                target.chmod(0o700)
        result = scanner.scan_skill(root)
        if result.analyzers_failed or not result.analyzers_used:
            raise ValueError()
        findings = []
        for item in result.findings:
            if item.severity.value not in ("MEDIUM", "HIGH", "CRITICAL"):
                continue
            path = Path(item.file_path or "SKILL.md")
            if path.is_relative_to(root):
                path = path.relative_to(root)
            findings.append({
                "path": str(path),
                "line": item.line_number or None,
                "rule": item.rule_id,
                "severity": item.severity.value,
                "category": item.category.value,
            })
        return findings


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        signal.alarm(12)
        try:
            files = json.loads(self.rfile.readline(64 * 1024 * 1024))
            self.wfile.write(json.dumps(scan(files)).encode())
        except Exception:
            self.wfile.write(b"null")
        finally:
            signal.alarm(0)


os.umask(0o077)
address.unlink(missing_ok=True)
with socketserver.UnixStreamServer(str(address), Handler) as server:
    server.serve_forever()
