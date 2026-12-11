"use client";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import CategoryIcon from "@/frontend/components/finance/CategoryIcon";
import { categoryColorFor, isPendingTransaction, shortDate } from "@/frontend/finance/presentation";
import type { PageProps } from "@/frontend/finance/types";
import { goalForTransfer, transactionAccountsLabel } from "@/frontend/finance/transactions";
import { brl, cardInvoiceForTransaction, today, type Transaction } from "@/shared/finance";
import { Link2, Pencil, Trash2 } from "lucide-react";
export default function TransactionTable({ rows, state, hidden, openEditor, askDelete, compact = false }: Pick<PageProps, "state" | "hidden" | "openEditor" | "askDelete"> & { rows: Transaction[]; compact?: boolean }) {
  function displayMoney(value: number) {
    return hidden ? "R$ •••••" : brl(value);
  }
  const categoryColor = (name: string) => categoryColorFor(state, name);
  const isPending = (transaction: Transaction) => isPendingTransaction(state, transaction);
  const linkedAccounts = new Set(state.goals.map((goal) => goal.accountId).filter(Boolean));
  const asOf = today();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Descrição</TableHead>
          <TableHead className="hide-small">Data</TableHead>
          {!compact && <TableHead className="hide-small">Conta</TableHead>}
          <TableHead className="text-right">Valor</TableHead>
          {!compact && <TableHead className="text-right">Ações</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((transaction) => {
          const invoice = cardInvoiceForTransaction(state, transaction);
          const invoicePayment = transaction.type === "transfer" && Boolean(invoice);
          const scheduled = invoicePayment && transaction.status === "paid" && transaction.date > asOf;
          const goal = goalForTransfer(state, transaction);
          const canLinkGoal = transaction.type === "transfer" && transaction.status === "paid" &&
            !goal && !invoice && linkedAccounts.has(transaction.toId) && transaction.date <= asOf;
          const installmentLabel = (transaction.installments ?? 1) > 1
            ? `Editar parcela ${transaction.installment ?? 1}/${transaction.installments} de ${transaction.title}`
            : `Editar ${transaction.title}`;
          return (
          <TableRow key={transaction.id}>
            <TableCell>
              <div className="transaction-name">
                <CategoryIcon
                  category={transaction.category}
                  color={categoryColor(transaction.category)}
                />
                <div>
                  <strong>
                    {transaction.title}
                    {(transaction.installments ?? 1) > 1 &&
                      ` · ${transaction.installment}/${transaction.installments}`}
                  </strong>
                  <span>
                    {goal ? `${transaction.fromGoalId ? "Resgate" : "Aporte"} · ${goal.name}`
                      : invoicePayment ? scheduled ? "Pagamento agendado" : "Pagamento de fatura"
                      : transaction.category}
                    {transaction.subcategory
                      ? ` · ${transaction.subcategory}`
                      : ""}
                    {transaction.purchaseDate && ` · Compra em ${shortDate(transaction.purchaseDate)}`}
                    {invoice && ` · Fatura vence ${shortDate(invoice.dueDate)}`}
                    {isPending(transaction) && (
                      <em>
                        {" "}
                        ·{" "}
                        {state.accounts.find(
                          (account) => account.id === transaction.accountId,
                        )?.kind === "credit"
                          ? "Na fatura"
                          : "Pendente"}
                      </em>
                    )}
                  </span>
                  {scheduled && !compact && (
                    <button className="text-button confirm-card-payment" type="button"
                      onClick={() => openEditor("transactions", transaction, { confirmScheduled: "true" })}>
                      Registrar como pago
                    </button>
                  )}
                </div>
              </div>
            </TableCell>
            <TableCell className="hide-small metadata">
              {shortDate(transaction.date)}
            </TableCell>
            {!compact && (
              <TableCell className="hide-small metadata">
                {transactionAccountsLabel(state, transaction)}
              </TableCell>
            )}
            <TableCell
              className={`amount text-right ${transaction.type === "income" ? "income" : ""}`}
            >
              {transaction.type === "income"
                ? "+"
                : transaction.type === "expense"
                  ? "−"
                  : ""}{" "}
              {displayMoney(transaction.amount)}
            </TableCell>
            {!compact && (
              <TableCell>
                <div className="row-actions">
                  {canLinkGoal && (
                    <button
                      className="icon-button"
                      aria-label={`Vincular ${transaction.title} a uma meta`}
                      title="Vincular a uma meta"
                      onClick={() => openEditor("transactions", transaction, { linkExisting: "true" })}
                    >
                      <Link2 size={16} />
                    </button>
                  )}
                  <button
                    className="icon-button"
                    aria-label={installmentLabel}
                    onClick={() => openEditor("transactions", transaction)}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    className="icon-button"
                    aria-label={`Excluir ${transaction.title}`}
                    onClick={() =>
                      askDelete(
                        "transactions",
                        transaction.id,
                        transaction.title,
                      )
                    }
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </TableCell>
            )}
          </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
