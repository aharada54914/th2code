// These contracts cover the exact predicates called by the host. See formal/README.md.
export function withinBudget(
  turns: number,
  runs: number,
  seconds: number,
  maxTurns: number,
  maxRuns: number,
  maxSeconds: number,
): boolean {
  //@ type turns nat
  //@ type runs nat
  //@ type seconds nat
  //@ type maxTurns nat
  //@ type maxRuns nat
  //@ type maxSeconds nat
  //@ ensures \result ==> turns <= maxTurns && runs <= maxRuns && seconds <= maxSeconds
  //@ ensures turns <= maxTurns && runs <= maxRuns && seconds <= maxSeconds ==> \result
  return turns <= maxTurns && runs <= maxRuns && seconds <= maxSeconds;
}

export function canOfferRetry(
  enabled: boolean,
  budgetStopped: boolean,
  parentStopped: boolean,
  childStopped: boolean,
): boolean {
  //@ ensures \result ==> enabled && !budgetStopped && !parentStopped && !childStopped
  //@ ensures enabled && !budgetStopped && !parentStopped && !childStopped ==> \result
  return enabled && !budgetStopped && !parentStopped && !childStopped;
}

export function allowRendererRequest(
  url: string,
  page: string,
  script: string,
  style: string,
): boolean {
  //@ ensures \result ==> url === page || url === script || url === style
  //@ ensures url === page || url === script || url === style ==> \result
  return url === page || url === script || url === style;
}
