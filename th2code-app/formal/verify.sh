#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(realpath "$TH2_PROOF_HOME")
export PDD_KIT_TOOLS_HOME="$root/tools"
export PATH="$root/tools/lean/4.34.0/toolchains/leanprover--lean4---v4.34.0/bin:$root/tools/lemmascript/0.6.19/node_modules/.bin:$root/tools/temurin-jre/21.0.13.1+2/bin:$PATH"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export LEAN_PATH="$work"
for lib in "$root"/vendor/{LemmaScript,velvet,LemmaScript/.lake/packages/*}/.lake/build/lib/lean; do
  LEAN_PATH="$LEAN_PATH:$lib"
done
cp host/guards.ts formal/guards.proof.lean formal/{Delegation,Recovery}.{tla,cfg} "$work/"
(
  cd "$work"
  kit="$root/pdd-kit/bin/pdd-kit.mjs"
  [[ $(node "$kit" --version) == "pdd-kit 0.0.12" && $(lsc version) == 0.6.19 ]]
  compile_contracts() {
    lsc gen --backend=lean guards.ts
    [[ $(grep -c '^  ensures ' guards.def.lean) == 6 ]]
    for part in types def; do
      lean -DwarningAsError=true -o "guards.$part.olean" "guards.$part.lean"
    done
  }
  compile_contracts
  lean -DwarningAsError=true guards.proof.lean | tee proof.log
  for name in withinBudget canOfferRetry allowRendererRequest; do
    grep -Fx "'$name.spec' depends on axioms: [propext, Classical.choice, Quot.sound]" proof.log
  done
  # Keep the contracts intact and weaken only the copied implementations.
  sed -i -e '/^  return turns/s/turns <= maxTurns/turns <= maxTurns + 1/' \
    -e '/^  return enabled/s/!childStopped/childStopped/' \
    -e '/^  return url/s|;$| \|\| url === "https://ingest.t3.codes";|' guards.ts
  compile_contracts
  if lean -DwarningAsError=true guards.proof.lean >mutant.log 2>&1; then
    echo "Invalid guards were proved" >&2
    exit 1
  fi
  [[ $(grep -c 'error: unsolved goals' mutant.log) == 3 ]] || { cat mutant.log; exit 1; }
  for name in withinBudget canOfferRetry allowRendererRequest; do
    grep -F "'$name.spec' depends on axioms:" mutant.log | grep -q 'sorryAx'
    echo "Rejected invalid $name"
  done
  for model in Delegation Recovery; do
    node "$kit" tool tla tlc "$model.tla" -workers 1 | tee "$model.log"
    grep -q '^PASS:' "$model.log"
  done
)
for model in Delegation Recovery; do
  python3 formal/check.py "$root/tla.jar" "$model" > "$work/$model.json"
done
python3 formal/check_stop_delivery.py "$root/tla.jar"
node --test test/{budget,guards,outbox,delegation}.test.ts
node formal/mutations.mjs "$work/Delegation.json" "$work/Recovery.json"
