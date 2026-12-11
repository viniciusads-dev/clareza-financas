import { accountBalances, type State, type Transaction } from "../../shared/finance";

export function isGoalTransfer(transaction?: Pick<Transaction, "toGoalId" | "fromGoalId">) {
  return Boolean(transaction?.toGoalId || transaction?.fromGoalId);
}

// Assess the replacement at the original and new dates, as well as against today's balance.
export function goalTransferConflict(
  state: State,
  asOf: string,
  previous?: Transaction,
  next?: Transaction,
) {
  const updated = {
    ...state,
    transactions: state.transactions.filter((transaction) => transaction.id !== previous?.id),
  };
  if (next) updated.transactions.push(next);

  const movements = [previous, next].filter((transaction) => transaction !== undefined);
  const goals = new Set(movements.flatMap(({ toGoalId, fromGoalId }) => [toGoalId, fromGoalId]));
  const accounts = new Set(movements.flatMap(({ accountId, toId }) => [accountId, toId]));
  const relevantGoals = updated.goals.filter(({ id }) => goals.has(id));

  for (const goal of relevantGoals) {
    const daily = new Map<string, number>();
    if (goal.openingReservedDate)
      daily.set(goal.openingReservedDate, goal.openingReserved ?? 0);
    for (const transaction of updated.transactions) {
      const direction = Number(transaction.toGoalId === goal.id) - Number(transaction.fromGoalId === goal.id);
      if (direction)
        daily.set(transaction.date, (daily.get(transaction.date) ?? 0) + direction * transaction.amount);
    }
    let saved = 0;
    for (const date of [...daily.keys()].sort()) {
      saved += daily.get(date)!;
      if (saved < 0)
        return "O valor supera o saldo guardado nesta meta ou compromete um resgate já registrado.";
    }
  }

  for (const date of new Set([asOf, ...movements.map((transaction) => transaction.date)])) {
    const before = accountBalances(state, date).available;
    const after = accountBalances(updated, date).available;
    for (const id of accounts) {
      if (id && after[id] < 0 && after[id] < before[id])
        return "Saldo disponível insuficiente na conta para esta movimentação.";
    }
  }
}
