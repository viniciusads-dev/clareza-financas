import {
  addMonths, cardInvoiceForPurchaseDate, cardInvoicesFor, money, splitAmount, today,
  type Account, type CardInvoice, type CardInvoicePeriod, type State,
} from "@/shared/finance";

export function cardDate(date: string) {
  return new Date(`${date}T12:00:00`).toLocaleDateString("pt-BR", {
    day: "2-digit", month: "2-digit", year: "numeric",
  });
}

export function amountInput(cents: number) {
  return (cents / 100).toFixed(2).replace(".", ",");
}

export function enteredAmount(value: string) {
  try {
    return money(value);
  } catch {
    return 0;
  }
}

export function invoiceForAction(card: Account, invoices: CardInvoice[], asOf = today()) {
  return invoices.find((invoice) => invoice.periodEnd < asOf && invoice.outstanding > 0) ??
    invoices.find((invoice) => invoice.id === cardInvoiceForPurchaseDate(card, asOf).id);
}

export function invoiceFields(invoice: CardInvoicePeriod) {
  return {
    invoiceMonth: invoice.dueMonth,
    cardInvoiceId: invoice.id,
    cardInvoicePeriodStart: invoice.periodStart,
    cardInvoicePeriodEnd: invoice.periodEnd,
    cardInvoiceDueDate: invoice.dueDate,
  };
}

export function cardPurchaseDraft(card?: Account) {
  return {
    cardIntent: "purchase",
    type: "expense",
    ...(card ? { accountId: card.id } : {}),
    status: "pending",
    category: "Outros",
  };
}

export function cardPaymentDraft(state: State, card: Account, invoice?: CardInvoice, asOf = today()) {
  const paymentAccounts = state.accounts.filter((account) => account.kind !== "credit");
  const previous = state.transactions
    .filter((transaction) => transaction.type === "transfer" && transaction.toId === card.id &&
      transaction.status === "paid" && transaction.date <= asOf &&
      paymentAccounts.some((account) => account.id === transaction.accountId))
    .sort((first, second) => second.date.localeCompare(first.date))[0];
  const selected = invoice ?? invoiceForAction(card, cardInvoicesFor(state, card, asOf), asOf);
  return {
    cardIntent: "payment",
    type: "transfer",
    accountId: previous?.accountId ?? (paymentAccounts.length === 1 ? paymentAccounts[0].id : ""),
    toId: card.id,
    title: "",
    date: asOf,
    amount: selected?.outstanding ? amountInput(selected.outstanding) : "",
    ...(selected ? invoiceFields(selected) : {}),
  };
}

export function cardPurchasePreview(card: Account, date: string, amount: number, installments: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
  const invoice = cardInvoiceForPurchaseDate(card, date);
  const valid = Number.isInteger(installments) && installments >= 1 && installments <= 48 && amount >= installments;
  return {
    invoice,
    installments: valid ? splitAmount(amount, installments) : [],
    lastDueDate: valid ? addMonths(invoice.dueDate, installments - 1) : invoice.dueDate,
  };
}
