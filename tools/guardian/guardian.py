#!/usr/bin/env python3
"""Guardián de arquitectura del stack FUSE.

Verifica reglas mecánicas de capas, dependencias y tamaño sobre un árbol de
código y las compara con una línea base congelada de deuda heredada.

Uso:
  python3 guardian.py --src <ruta> [--baseline baseline.json] [--json]
  python3 guardian.py --src <ruta> --write-baseline baseline.json --allow-rewrite

Códigos de salida: 0 sin hallazgos nuevos bloqueantes; 1 con hallazgos nuevos
bloqueantes; 2 error de uso.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from dataclasses import dataclass, field, asdict
from pathlib import Path

FORBIDDEN_IN_DOMAIN = (
    "@nestjs/",
    "@prisma/",
    "prisma",
    "next",
    "react",
    "axios",
    "ioredis",
    "redis",
    "bullmq",
    "express",
)
FORBIDDEN_IN_APPLICATION = (
    "@prisma/",
    "prisma",
    "ioredis",
    "redis",
    "bullmq",
)
ORM_MARKERS = ("@prisma/client", "PrismaService", "prisma.")
IMPORT_RE = re.compile(
    r"""(?:^\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\))""",
    re.MULTILINE,
)
ENV_RE = re.compile(r"process\.env\.")
SKIP_DIRS = {"node_modules", "dist", ".next", "coverage", "build", ".turbo"}

SEVERITY_ORDER = {"error": 0, "warning": 1}


@dataclass
class Finding:
    rule: str
    severity: str
    file: str
    line: int
    message: str
    known: bool = False
    reason: str = ""

    @property
    def key(self) -> str:
        return f"{self.rule}|{self.file}"


@dataclass
class RuleMeta:
    code: str
    title: str
    severity: str
    description: str


RULES: dict[str, RuleMeta] = {
    "G-01": RuleMeta("G-01", "Anatomía de capas por módulo", "warning",
                     "Cada módulo con controladores debe tener domain/ y application/."),
    "G-02": RuleMeta("G-02", "Dominio sin framework ni ORM", "error",
                     "El dominio no puede importar NestJS, Prisma ni clientes de terceros."),
    "G-03": RuleMeta("G-03", "Aplicación sin infraestructura", "error",
                     "La aplicación no puede importar ORM ni infraestructura."),
    "G-04": RuleMeta("G-04", "Controlador sin acceso directo al ORM", "error",
                     "Los controladores no acceden a Prisma: delegan en casos de uso."),
    "G-05": RuleMeta("G-05", "Controlador sin lógica acumulada", "warning",
                     "Los controladores se mantienen por debajo del umbral de líneas."),
    "G-06": RuleMeta("G-06", "Tamaño máximo de archivo", "warning",
                     "Ningún archivo supera el umbral de líneas configurado."),
    "G-07": RuleMeta("G-07", "Entorno fuera de la configuración", "warning",
                     "El dominio y la aplicación no leen variables de entorno."),
    "G-08": RuleMeta("G-08", "Regla de dominio con prueba", "warning",
                     "Cada archivo de dominio tiene su prueba correspondiente."),
}


def iter_ts_files(src: Path):
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".")]
        for name in files:
            if name.endswith(".ts") and not name.endswith(".d.ts"):
                yield Path(root) / name


def imports_of(text: str) -> list[tuple[str, int]]:
    found = []
    for match in IMPORT_RE.finditer(text):
        spec = match.group(1) or match.group(2) or ""
        found.append((spec, text.count("\n", 0, match.start()) + 1))
    return found


def rel(path: Path, src: Path) -> str:
    return path.relative_to(src).as_posix()


def analyze(src: Path, max_controller_lines: int, max_file_lines: int) -> list[Finding]:
    findings: list[Finding] = []
    modules_dir = src / "modules"

    if modules_dir.is_dir():
        for module in sorted(p for p in modules_dir.iterdir() if p.is_dir()):
            controllers = list(module.rglob("*.controller.ts"))
            if not controllers:
                continue
            for layer in ("domain", "application"):
                if not (module / layer).is_dir():
                    findings.append(Finding(
                        rule="G-01", severity="warning", file=rel(module, src), line=1,
                        message=f"El módulo {module.name} tiene controladores y no tiene la capa {layer}/.",
                    ))

    for path in iter_ts_files(src):
        text = path.read_text(encoding="utf-8", errors="replace")
        rel_path = rel(path, src)
        lines = text.count("\n") + 1
        parts = rel_path.split("/")
        layer = next((p for p in parts if p in {"domain", "application", "infrastructure"}), None)
        is_controller = path.name.endswith(".controller.ts")

        specs = imports_of(text)

        if layer == "domain":
            for spec, line in specs:
                if any(spec.startswith(prefix) or spec == prefix for prefix in FORBIDDEN_IN_DOMAIN):
                    findings.append(Finding(
                        rule="G-02", severity="error", file=rel_path, line=line,
                        message=f"El dominio importa '{spec}'.",
                    ))

        if layer == "application":
            for spec, line in specs:
                if any(spec.startswith(prefix) or spec == prefix for prefix in FORBIDDEN_IN_APPLICATION):
                    findings.append(Finding(
                        rule="G-03", severity="error", file=rel_path, line=line,
                        message=f"La aplicación importa '{spec}'.",
                    ))
                if spec.startswith(".") and "infrastructure" in spec:
                    findings.append(Finding(
                        rule="G-03", severity="error", file=rel_path, line=line,
                        message=f"La aplicación importa infraestructura ({spec}).",
                    ))

        if is_controller:
            for spec, line in specs:
                if spec.startswith("@prisma/") or "PrismaService" in spec:
                    findings.append(Finding(
                        rule="G-04", severity="error", file=rel_path, line=line,
                        message=f"El controlador importa '{spec}'.",
                    ))
                if any(marker in spec for marker in ORM_MARKERS):
                    findings.append(Finding(
                        rule="G-04", severity="error", file=rel_path, line=line,
                        message=f"El controlador accede al ORM ('{spec}').",
                    ))
            if lines > max_controller_lines:
                findings.append(Finding(
                    rule="G-05", severity="warning", file=rel_path, line=lines,
                    message=f"El controlador tiene {lines} líneas (máximo {max_controller_lines}).",
                ))

        if lines > max_file_lines:
            findings.append(Finding(
                rule="G-06", severity="warning", file=rel_path, line=lines,
                message=f"El archivo tiene {lines} líneas (máximo {max_file_lines}).",
            ))

        if ENV_RE.search(text) and layer in {"domain", "application"} and not path.name.endswith(".spec.ts"):
            findings.append(Finding(
                rule="G-07", severity="warning", file=rel_path, line=1,
                message="El dominio o la aplicación leen variables de entorno; la configuración se resuelve en infraestructura.",
            ))

        if layer == "domain" and not path.name.endswith(".spec.ts"):
            sibling = path.with_suffix(".spec.ts")
            if not sibling.exists():
                findings.append(Finding(
                    rule="G-08", severity="warning", file=rel_path, line=1,
                    message="El archivo de dominio no tiene prueba propia (.spec.ts).",
                ))

    return findings


def load_baseline(path: Path | None) -> dict[str, str]:
    if not path or not path.exists():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    baseline = {}
    for entry in data.get("findings", []):
        baseline[f"{entry['rule']}|{entry['file']}"] = entry.get("reason", "")
    return baseline


def write_baseline(path: Path, findings: list[Finding], previous: dict[str, str], notes: str) -> None:
    entries = []
    for finding in sorted(findings, key=lambda f: (f.rule, f.file)):
        reason = previous.get(finding.key, "")
        entries.append({
            "rule": finding.rule,
            "file": finding.file,
            "reason": reason,
            "message": finding.message,
        })
    payload = {
        "version": 1,
        "notes": notes or "Deuda heredada congelada. Cada entrada exige un motivo escrito.",
        "findings": entries,
    }
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def report(findings: list[Finding], baseline: dict[str, str], src: Path,
           fail_on: str, as_json: bool) -> int:
    for finding in findings:
        finding.known = finding.key in baseline
        finding.reason = baseline.get(finding.key, "")

    new_findings = [f for f in findings if not f.known]
    inherited = [f for f in findings if f.known]

    blocking = [f for f in new_findings if f.severity == "error"]
    if fail_on == "warning":
        blocking = new_findings
    elif fail_on == "none":
        blocking = []

    if as_json:
        print(json.dumps({
            "source": str(src),
            "rules": {code: asdict(meta) for code, meta in RULES.items()},
            "new": [asdict(f) for f in new_findings],
            "inherited": [asdict(f) for f in inherited],
            "blocking": len(blocking),
            "exit_code": 1 if blocking else 0,
        }, ensure_ascii=False, indent=2))
        return 1 if blocking else 0

    print(f"GUARDIÁN DE ARQUITECTURA — {src}")
    print(f"{'Regla':<7} {'Severidad':<12} {'Nuevos':>7} {'Heredados':>10} {'Total':>6}")
    print("-" * 46)
    totals = {}
    for finding in findings:
        bucket = totals.setdefault(finding.rule, {"new": 0, "old": 0})
        bucket["new" if not finding.known else "old"] += 1
    for code in sorted(RULES):
        bucket = totals.get(code, {"new": 0, "old": 0})
        print(f"{code:<7} {RULES[code].severity:<12} {bucket['new']:>7} {bucket['old']:>10} "
              f"{bucket['new'] + bucket['old']:>6}")
    print("-" * 46)
    print(f"Total: {len(findings)} hallazgos · {len(new_findings)} nuevos · {len(inherited)} heredados")

    if new_findings:
        print("\nHALLAZGOS NUEVOS (bloquean salvo excepción registrada):")
        for finding in sorted(new_findings, key=lambda f: (f.rule, f.file)):
            print(f"  [{finding.rule}] {finding.file}:{finding.line} — {finding.message}")
    if inherited:
        print("\nHALLAZGOS HEREDADOS (línea base congelada):")
        for finding in sorted(inherited, key=lambda f: (f.rule, f.file)):
            reason = finding.reason or "SIN MOTIVO REGISTRADO"
            print(f"  [{finding.rule}] {finding.file} — {reason}")

    print(f"\nBloqueantes: {len(blocking)}")
    print("Código de salida: " + ("1" if blocking else "0"))
    return 1 if blocking else 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Guardián de arquitectura del stack FUSE")
    parser.add_argument("--src", required=True, help="Raíz del árbol de código a analizar")
    parser.add_argument("--baseline", help="Línea base congelada en JSON")
    parser.add_argument("--write-baseline", help="Escribe una línea base nueva")
    parser.add_argument("--allow-rewrite", action="store_true",
                        help="Permite sobrescribir la línea base conservando los motivos")
    parser.add_argument("--max-controller-lines", type=int, default=400)
    parser.add_argument("--max-file-lines", type=int, default=700)
    parser.add_argument("--fail-on", choices=["error", "warning", "none"], default="error")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    src = Path(args.src).resolve()
    if not src.is_dir():
        print(f"ERROR: no existe el directorio '{args.src}'", file=sys.stderr)
        return 2

    baseline_path = Path(args.baseline) if args.baseline else None
    baseline = load_baseline(baseline_path)
    findings = analyze(src, args.max_controller_lines, args.max_file_lines)

    if args.write_baseline:
        target = Path(args.write_baseline)
        if target.exists() and not args.allow_rewrite:
            print(f"ERROR: '{target}' ya existe; usa --allow-rewrite para regenerarlo.", file=sys.stderr)
            return 2
        write_baseline(target, findings, baseline, "Deuda heredada congelada. Cada entrada exige un motivo escrito.")
        missing = [f.key for f in findings if not baseline.get(f.key)]
        print(f"Línea base escrita en {target} con {len(findings)} entradas.")
        if missing:
            print(f"AVISO: {len(missing)} entradas quedan SIN MOTIVO: complétalas antes de usar el guardián como evidencia.")
            for key in missing[:20]:
                print(f"  - {key}")
        return 0

    return report(findings, baseline, src, args.fail_on, args.json)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
