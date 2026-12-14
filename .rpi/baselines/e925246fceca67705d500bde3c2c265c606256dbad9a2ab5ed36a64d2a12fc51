#!/usr/bin/env python3
"""Check finding fields in a Markdown report or run --self-test.

Standalone success covers field format only. rpi-dispatch.py also compares
sections, finding blocks and the wave index against the original audit returns.
"""

from datetime import date
import argparse
import os
import re
import sys

# Validate finding IDs before rpi-remediate parses the report.
ID_VALID = re.compile(r"^(AR|FE|BE|PE|DO|SE|QA|UX|AS)-(B|H|M|L|S)[0-9]+$")
# Loose "looks like someone tried to write a Finding-ID" — used to detect
# malformed IDs (lowercase, wrong severity letter, etc.) that the consumer
# would silently drop.
ID_SHAPED = re.compile(r"^[A-Za-z]{2}-[A-Za-z]?[0-9]+")
# A file:line reference, e.g. src/app.ts:42 or path/x.py:110-130.
FILELINE = re.compile(r"\S+:[0-9]+")

REQUIRED_FIELDS = [
    "Severity",
    "Time horizon",
    "Evidence type",
    "Files",
    "What's happening",
    "Why it matters",
    "Recommendation",
    "Regression risk",
    "Expected impact",
    "Effort estimate",
]


class Block:
    def __init__(self, heading_line, section=None):
        self.section = section
        self.heading = heading_line.rstrip("\n")
        self.body_lines = []

    @property
    def first_token(self):
        # "#### SE-B1 Title" -> "SE-B1"
        parts = self.heading[4:].strip().split()
        return parts[0] if parts else ""

    @property
    def body(self):
        return "\n".join(self.body_lines)

    def field_value(self, name):
        # Return the text after "**Name:**" on its line, or None.
        m = re.search(
            r"\*\*" + re.escape(name) + r":\*\*(.*)",
            self.body,
        )
        return m.group(1).strip() if m else None


SECTIONS = (
    "1. Executive Summary",
    "2. System Architecture Overview",
    "3. End-to-End Flow Analysis",
    "4. Frontend / UI Findings (Staff Frontend Engineer)",
    "5. Backend / API / Data Findings (Staff Backend Engineer)",
    "6. Performance and Scalability Findings (Performance Engineer)",
    "7. Reliability / DevOps / Observability Findings (DevOps / SRE Lead)",
    "8. Security / Privacy Findings (Security Reviewer)",
    "9. Code Quality / Maintainability Findings (Principal Architect)",
    "10. Testing / QA Findings (QA / Reliability Lead)",
    "11. UX Cohesion / Design System Findings (Product Designer / UX Lead)",
    "11a. Agent-Facing Surface Findings (Agent Surface Engineer)",
    "12. Prioritized Action Plan",
    "13. Top 10 Highest-ROI Improvements",
    "14. Before Launch / After Launch / Later Strategic",
    "15. Open Questions / Assumptions",
    "16. Final Verdict",
)
DOMAIN_SECTION = dict(zip(("FE", "BE", "PE", "DO", "SE", "AR", "QA", "UX", "AS"), SECTIONS[3:12]))
WAVES = {
    "### Before launch (Wave 1)": "Before launch",
    "### After launch (Wave 2)": "After launch",
    "### Later / strategic (Wave 3)": "Later",
}
SEVERITIES = {"B": "launch-blocker", "H": "high", "M": "medium", "L": "low", "S": "strategic"}


class Report:
    """Parse the same lines for standalone fields and v2 coverage. Keep repeated headings and IDs."""

    def __init__(self, text):
        self.blocks = []
        self.headings = []
        self.sections = {}
        self.generated = []
        self.hidden = []
        current = section = fence = None
        for line in text.splitlines():
            marker = re.match(r"^ {0,3}(\x60{3,}|~{3,})", line)
            if marker:
                if not fence:
                    fence = marker[1]
                    if section in self.sections:
                        self.sections[section].append("")  # A fence ends a Markdown table.
                elif marker[1].startswith(fence) and line.strip() == marker[1]:
                    fence = None
            heading = re.match(r"^\s*####\s+(\S+)", line)
            if heading and ID_SHAPED.match(heading[1]) and (fence or not line.startswith("#### ")):
                self.hidden.append(f"{heading[1]}: finding heading must be unindented and outside fences")
            if fence and (line.startswith(("> Generated on ", "- Verdict:")) or re.match(r"^## [0-9]", line)):
                self.hidden.append("report date, numbered sections and verdict must be outside code fences")
            if fence or marker:
                continue
            if line.startswith("> Generated on "):
                self.generated.append(line)
            if line.startswith(("# ", "## ")):
                current = None
                section = line[3:] if line.startswith("## ") else None
                if section and section[0].isdigit():
                    self.headings.append(section)
                    self.sections.setdefault(section, [])
                continue
            if section in self.sections:
                self.sections[section].append(line)
            if line.startswith("#### "):
                current = Block(line, section)
                self.blocks.append(current)
            elif current is not None:
                current.body_lines.append(line)

    def layout_errors(self, applicable, expected):
        errors = list(self.hidden)
        required = [s for s in SECTIONS if applicable or s != DOMAIN_SECTION["AS"]]
        if self.headings != required:
            for title in required:
                if self.headings.count(title) != 1:
                    errors.append("missing or duplicate section " + title)
            for title in self.headings:
                if title not in required:
                    errors.append("unexpected section " + title)
            if not errors:
                errors.append("report sections out of order")
        for title, lines in self.sections.items():
            if not any(line.strip() for line in lines):
                errors.append("empty section " + title)
        stamp = re.match(r"^> Generated on (\d{4}-\d{2}-\d{2})(?: |$)", self.generated[0]) if len(self.generated) == 1 else None
        try:
            if not stamp:
                raise ValueError
            date.fromisoformat(stamp[1])
        except ValueError:
            errors.append("report requires one Generated on YYYY-MM-DD date")

        # Standalone validation has already checked the ID grammar and multiplicity.
        actual = {}
        for block in self.blocks:
            if is_finding_candidate(block):
                actual[block.first_token] = checked_horizon(block, errors)
        errors.extend(compare_inventory("finding block", expected, actual))
        errors.extend(priority_errors(self.sections.get("12. Prioritized Action Plan", []), expected))
        errors.extend(wave_errors(self.sections.get("14. Before Launch / After Launch / Later Strategic", []), expected))
        errors.extend(self.verdict_errors(actual))
        return errors

    def verdict_errors(self, actual):
        errors = []
        verdict = "READY"
        if any(identifier[3] == "B" for identifier in actual):
            verdict = "NOT READY"
        elif any(identifier[3] == "H" and horizon == "Before launch" for identifier, horizon in actual.items()):
            verdict = "CONDITIONAL"
        for section in (SECTIONS[0], SECTIONS[-1]):
            lines = [line for line in self.sections.get(section, []) if line.startswith("- Verdict:")]
            if lines != ["- Verdict: " + verdict]:
                errors.append(f"section {section}: expected one Verdict: {verdict}")
        return errors


def checked_horizon(block, errors):
    identifier = block.first_token
    domain, severity = ID_VALID.fullmatch(identifier).group(1, 2)
    if identifier[4] == "0":
        errors.append(f"{identifier}: finding counter must start at 1")
    if block.section != DOMAIN_SECTION[domain]:
        errors.append(f"{identifier}: expected section {DOMAIN_SECTION[domain]}, found {block.section}")
    if not block.heading.startswith("#### " + identifier + " ") or not block.heading.split(identifier, 1)[1].strip():
        errors.append(f"{identifier}: expected a finding title")

    # A prose example must never supply a mandatory field or mask its real value.
    values = {}
    for field in REQUIRED_FIELDS:
        prefix = f"- **{field}:**"
        entries = [line[len(prefix):].strip() for line in block.body_lines if line.startswith(prefix)]
        if len(entries) != 1 or not entries[0]:
            errors.append(f"{identifier}: missing, empty or duplicate field {field}")
        else:
            values[field] = entries[0]
    if not FILELINE.search(values.get("Files", "")):
        errors.append(f"{identifier}: no file:line ref in Files")
    if values.get("Severity") != SEVERITIES[severity]:
        errors.append(f"{identifier}: Severity must be {SEVERITIES[severity]}")
    if values.get("Evidence type") not in ("[evidence]", "[inference]"):
        errors.append(f"{identifier}: invalid Evidence type")
    if values.get("Effort estimate") not in ("S", "M", "L", "XL"):
        errors.append(f"{identifier}: invalid Effort estimate")
    return values.get("Time horizon")


def table_cells(line):
    if line.expandtabs(4).startswith("    "):
        return []
    cells = re.split(r"(?<!\\)\|", line.strip())
    if len(cells) < 2:
        return []
    if not cells[0]:
        cells.pop(0)
    if not cells[-1]:
        cells.pop()
    return [cell.strip() for cell in cells]


def priority_errors(lines, expected):
    rows = [table_cells(line) for line in lines]
    starts = [i + 2 for i, (header, rule) in enumerate(zip(rows, rows[1:]))
              if header and header[0] == "ID" and len(header) == len(rule)
              and all(re.fullmatch(r":?-+:?", cell) for cell in rule)]
    if len(starts) != 1:
        return ["section 12: expected one priority table with an ID column"]

    errors = []
    seen = set()
    for row in rows[starts[0]:]:
        if not row:
            break
        cell = row[0]
        link = re.fullmatch(r"\[([^]]+)\]\(.+\)", cell)
        identifier = link[1] if link else cell
        if identifier in seen:
            errors.append(f"{identifier}: duplicate priority row")
        seen.add(identifier)
    return errors + compare_ids("priority row", expected.keys(), seen)


def wave_errors(lines, expected):
    errors = []
    groups = []
    for line in lines:
        if line in WAVES:
            groups.append((line, []))
        elif line.strip():
            if groups:
                groups[-1][1].append(line)
            else:
                errors.append(f"section 14: row outside wave: {line}")
    if [heading for heading, _ in groups] != list(WAVES):
        errors.append("section 14: missing, duplicate or misordered wave headings")
    index = {}
    for heading, rows in groups:
        if rows == ["None"]:
            continue
        if not rows:
            errors.append(f"section 14: empty wave {heading}, use None")
        for line in rows:
            match = re.fullmatch(r"- (\S+): (\S.*)", line)
            if not match:
                errors.append(f"section 14: invalid wave row: {line}")
                continue
            identifier = match[1]
            if identifier in index:
                errors.append(f"{identifier}: duplicate wave row")
            index[identifier] = WAVES[heading]
    return errors + compare_inventory("wave row", expected, index)


def compare_ids(label, expected, actual):
    errors = [f"{identifier}: missing {label}" for identifier in sorted(expected - actual)]
    errors.extend(f"{identifier}: unexpected {label}" for identifier in sorted(actual - expected))
    return errors


def compare_inventory(label, expected, actual):
    errors = compare_ids(label, expected.keys(), actual.keys())
    for identifier in sorted(actual.keys() & expected.keys()):
        if actual[identifier] != expected[identifier]:
            errors.append(f"{identifier}: {label} horizon {actual[identifier]!r}, expected {expected[identifier]!r}")
    return errors


def is_finding_candidate(block):
    """A #### block we should hold to the contract: it either attempts a
    Finding-ID or carries finding fields (so a dropped one is a real loss)."""
    return bool(ID_SHAPED.match(block.first_token)) or (
        "**Severity:**" in block.body
    )


def validate_text(text):
    """Return a list of (finding-label, reason) violations."""
    report = Report(text)
    return [("report", error) for error in report.hidden] + validate_blocks(report.blocks)


def validate_blocks(blocks):
    errors = []
    seen = set()
    for block in blocks:
        if not is_finding_candidate(block):
            continue
        label = block.first_token or block.heading.strip()
        if block.first_token in seen:
            errors.append((label, "duplicate Finding-ID"))
        seen.add(block.first_token)
        if not ID_VALID.match(block.first_token):
            errors.append(
                (label, "invalid or missing Finding-ID "
                        "(want <AR|FE|BE|PE|DO|SE|QA|UX|AS>-<B|H|M|L|S><n>)")
            )
        for field in REQUIRED_FIELDS:
            if block.field_value(field) is None:
                errors.append((label, f"missing required field: {field}"))
            elif not block.field_value(field):
                errors.append((label, f"empty required field: {field}"))
        files = block.field_value("Files")
        if files is not None and not FILELINE.search(files):
            errors.append(
                (label, "no file:line ref in Files (no refs = no finding)")
            )
    return errors


def validate_file(path):
    with open(path, encoding="utf-8", errors="replace") as fh:
        return validate_text(fh.read())


# --- bundled fixtures for --self-test -------------------------------------

VALID_FIXTURE = """## 5. Backend

#### BE-H1 N+1 query in the orders endpoint
- **Severity:** high
- **Time horizon:** Before launch
- **Evidence type:** [evidence]
- **Files:** src/orders/api.ts:42, src/orders/repo.ts:110-130
- **What's happening:** the list endpoint issues one query per row.
- **Why it matters:** p95 latency scales with result size.
- **Recommendation:** batch the lookups with a single join.
- **Regression risk:** join must preserve per-row ordering the UI relies on.
- **Expected impact:** flat latency under load.
- **Effort estimate:** M

## 6. Performance

### Domain Model
Plain prose, not a finding.

## 11a. Agent-Facing Surface

#### AS-H1 Tool handler has no schema validation on input
- **Severity:** high
- **Time horizon:** Before launch
- **Evidence type:** [evidence]
- **Files:** src/mcp/tools/create-order.ts:18, src/mcp/tools/create-order.ts:35-52
- **What's happening:** the `create_order` tool handler casts the model's
  arguments straight to the domain type with no schema check, so a malformed
  or adversarial call reaches the order-creation code path unvalidated.
- **Why it matters:** the agent surface is an untrusted input boundary; a bad
  tool call can corrupt order state the same way an unvalidated HTTP body
  would.
- **Recommendation:** validate arguments against the declared input schema
  before invoking the handler, and return a structured error the model can
  recover from.
- **Regression risk:** stricter validation could reject payloads the model
  currently sends successfully; confirm the schema matches every field the
  handler actually reads.
- **Expected impact:** malformed tool calls fail fast with an actionable
  error instead of corrupting order state.
- **Effort estimate:** S
"""

INVALID_FIXTURE = """## 5. Backend

#### be-h1 lowercase id is malformed
- **Severity:** high
- **Time horizon:** Before launch
- **Evidence type:** [evidence]
- **Files:** src/orders/api.ts:42
- **What's happening:** x
- **Why it matters:** y
- **Recommendation:** z
- **Regression risk:** none — additive index only.
- **Expected impact:** w
- **Effort estimate:** M

#### SE-B1 missing fields and no file:line
- **Severity:** launch-blocker
- **Files:** src/auth/login.ts
- **Why it matters:** y
"""


def self_test():
    ok = True
    valid_errs = validate_text(VALID_FIXTURE)
    if valid_errs:
        ok = False
        print("SELF-TEST FAIL: valid fixture reported errors:")
        for label, reason in valid_errs:
            print(f"  {label}: {reason}")
    else:
        print("SELF-TEST PASS: valid fixture clean")

    invalid_errs = validate_text(INVALID_FIXTURE)
    # Expect: bad ID on be-h1, plus SE-B1 missing several fields + no file:line.
    labels = {label for label, _ in invalid_errs}
    expect_bad_id = any(
        "invalid or missing Finding-ID" in r for _, r in invalid_errs
    )
    expect_missing = any("missing required field" in r for _, r in invalid_errs)
    expect_noref = any("no file:line ref" in r for _, r in invalid_errs)
    if invalid_errs and expect_bad_id and expect_missing and expect_noref:
        print(f"SELF-TEST PASS: invalid fixture flagged "
              f"{len(invalid_errs)} violations across {sorted(labels)}")
    else:
        ok = False
        print("SELF-TEST FAIL: invalid fixture not fully flagged:")
        for label, reason in invalid_errs:
            print(f"  {label}: {reason}")
    return ok


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", nargs="?", help="path to the pre-launch report")
    parser.add_argument("--self-test", action="store_true",
                        help="run bundled fixtures and exit")
    args = parser.parse_args()

    if args.self_test:
        sys.exit(0 if self_test() else 1)

    if not args.report:
        parser.error("a report path is required (or use --self-test)")
    if not os.path.isfile(args.report):
        print(f"ERROR: report not found: {args.report}", file=sys.stderr)
        sys.exit(2)

    errors = validate_file(args.report)
    if errors:
        print(f"CONTRACT VIOLATION: {len(errors)} issue(s) in {args.report}",
              file=sys.stderr)
        for label, reason in errors:
            print(f"  {label}: {reason}", file=sys.stderr)
        sys.exit(1)
    print(f"OK: finding fields valid, coverage not checked ({args.report})")
    sys.exit(0)


if __name__ == "__main__":
    main()
