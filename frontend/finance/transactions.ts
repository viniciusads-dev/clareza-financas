
import { type State, type Transaction } from "@/shared/finance";

import { isPendingTransaction } from "@/frontend/finance/presentation";

export function goalForTransfer(state: State, transaction: Transaction) {
  const goalId = transaction.toGoalId ?? transaction.fromGoalId;
  return goalId ? state.goals.find((goal) => goal.id === goalId) : undefined;
}

export function transactionAccountsLabel(state: State, transaction: Transaction) {
  const source = state.accounts.find((account) => account.id === transaction.accountId)?.name ?? "";
  if (transaction.type !== "transfer") return source;
  const destination = state.accounts.find((account) => account.id === transaction.toId)?.name ?? "";
  const goal = goalForTransfer(state, transaction);
  if (goal && transaction.fromGoalId) return `${source} · ${goal.name} → ${destination}`;
  if (goal) return `${source} → ${destination} · ${goal.name}`;
  return destination ? `${source} → ${destination}` : source;
}

export function filterTransactions(state: State, transactions: Transaction[], search: string, filter: string) {
const isPending = (transaction: Transaction) => isPendingTransaction(state, transaction); return [...transactions]
    .filter(
      (transaction) =>
        (filter === "all" ||
          (filter === "pending" && isPending(transaction)) ||
          transaction.type === filter) &&
        `${transaction.title} ${transaction.category} ${transaction.subcategory ?? ""} ${goalForTransfer(state, transaction)?.name ?? ""}`
          .toLocaleLowerCase()
          .includes(search.toLocaleLowerCase()),
    )
    .sort((a, b) => b.date.localeCompare(a.date));
}
