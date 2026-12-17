"""A13: distinguish late first delivery from duplicate delivery in Delegation."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
PROPERTY = "NoDeliveryAfterStop"
FORMULA = "[][stopped => UNCHANGED deliveries]_vars"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def run(jar, name, spec, cfg):
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp)
        (path / "Delegation.tla").write_text(spec, encoding="utf-8")
        (path / "Delegation.cfg").write_text(cfg, encoding="utf-8")
        result = subprocess.run(
            ["java", "-XX:+UseParallelGC", "-Xmx512m", "-cp", str(jar), "tlc2.TLC",
             "-workers", "1", "-config", "Delegation.cfg", "Delegation.tla"],
            cwd=temp, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, timeout=120,
        )
    out = result.stdout
    counts = re.search(r"([\d,]+) states generated, ([\d,]+) distinct states found", out)
    steps = [s.split(" line ")[0] for s in re.findall(r"^State \d+: <([^>\n]+)>", out, re.M)]
    if name == "mutant_with_added_property":
        # Single-worker breadth-first search. The initial state is not a transition.
        ok = (result.returncode != 0 and f"Action property {PROPERTY} is violated" in out
              and steps[:1] == ["Initial predicate"]
              and re.fullmatch(r"Start\(([abc])\) Approve\(\1\) Run\(\1\) Apply\(\1\) Stop Deliver\(\1\)",
                               " ".join(steps[1:])))
    else:
        ok = result.returncode == 0 and "No error has been found" in out and not steps
        if name == "mutant_original_checks":
            ok = ok and "Finished checking temporal properties" in out
    if not ok or not counts:
        raise SystemExit(f"Unexpected result for {name}\n{out[-3500:]}")
    print(f"PASS {name}", file=sys.stderr)
    return {
        "case": name, "spec_sha256": sha(spec.encode()), "cfg_sha256": sha(cfg.encode()),
        "tlc_exit": result.returncode, "distinct_states": int(counts[2].replace(",", "")),
        "violation": PROPERTY if steps else None, "transitions": steps[1:],
    }


def main():
    if len(sys.argv) != 2:
        raise SystemExit("python3 formal/check_stop_delivery.py /path/to/tla2tools.jar")
    jar = Path(sys.argv[1]).resolve()
    spec = (ROOT / "Delegation.tla").read_bytes()
    cfg = (ROOT / "Delegation.cfg").read_bytes()
    baseline = json.loads((ROOT / "checked.json").read_text())
    hashes = {"spec_sha256": sha(spec), "config_sha256": sha(cfg),
              "tla2tools_sha256": sha(jar.read_bytes())}
    if any(baseline[key] != val for key, val in hashes.items()):
        raise SystemExit("Use the reviewed Delegation inputs and TLC v1.8.0.")
    spec, cfg = spec.decode(), cfg.decode()
    guard = r"Deliver(c) == /\ ~stopped"
    if spec.count(guard) != 1:
        raise SystemExit("Unexpected delivery guard")
    mutant = spec.replace(guard, "Deliver(c) ==")
    definition = f"{PROPERTY} == {FORMULA}\n"
    added = cfg.replace("PROPERTIES\n", f"PROPERTIES\n  {PROPERTY}\n")
    only = cfg.split("INVARIANTS\n")[0] + f"PROPERTY {PROPERTY}\nCHECK_DEADLOCK FALSE\n"
    if added == cfg or "INVARIANTS" in only:
        raise SystemExit("Unexpected Delegation configuration")
    cases = [
        run(jar, "mutant_original_checks", mutant, cfg),
        run(jar, "mutant_with_added_property",
            mutant.replace("EventualDelivery ==", definition + "EventualDelivery =="), added),
        run(jar, "original_new_property_only",
            spec.replace("EventualDelivery ==", definition + "EventualDelivery =="), only),
    ]
    print(json.dumps({**hashes, "property": FORMULA, "cases": cases}, indent=2))


if __name__ == "__main__":
    main()
