"use client";

import Picker from "@/frontend/components/finance/Picker";
import { amountInput, cardDate, enteredAmount } from "@/frontend/finance/card-actions";
import { monthLabel } from "@/frontend/finance/presentation";
import { brl, today, type Account, type CardInvoice, type CardInvoicePeriod, type Transaction } from "@/shared/finance";

export default function CardPaymentFields({ values, cards, accounts, invoice, invoices, invoiceBalance, existing, onCardChange, onInvoiceChange, field }: {
  values: Record<string, string>;
  cards: Account[];
  accounts: Account[];
  invoice: CardInvoicePeriod;
  invoices: CardInvoicePeriod[];
  invoiceBalance?: CardInvoice;
  existing?: Transaction;
  onCardChange: (card: Account) => void;
  onInvoiceChange: (invoice: CardInvoicePeriod) => void;
  field: (key: string, value: string) => void;
}) {
  const todayDate = today();
  const scheduled = values.date > todayDate;
  const editingThisInvoice = Boolean(existing && invoiceBalance?.payments.some((payment) => payment.id === existing.id));
  const replacedPayment = editingThisInvoice ? existing : undefined;
  const otherPaid = (invoiceBalance?.paid ?? 0) -
    (replacedPayment && replacedPayment.date <= todayDate ? replacedPayment.amount : 0);
  const outstanding = Math.max(0, (invoiceBalance?.spent ?? 0) - otherPaid);
  const otherScheduled = (invoiceBalance?.scheduledPayment ?? 0) -
    (replacedPayment && replacedPayment.date > todayDate ? replacedPayment.amount : 0);
  const amount = enteredAmount(values.amount);

  return (
    <>
      <div className="card-payment-context">
        <Picker label="Cartão" value={values.toId} options={cards.map(({ id, name }) => ({ value: id, label: name }))}
          onChange={(id) => {
            const card = cards.find((item) => item.id === id);
            if (card) onCardChange(card);
          }}
        />
        <label className="field">
          <span>Fatura</span>
          <select value={invoice.id} onChange={(event) => {
            const next = invoices.find((item) => item.id === event.target.value);
            if (next) onInvoiceChange(next);
          }}>
            {[...invoices].reverse().map((item) => (
              <option key={item.id} value={item.id}>
                {monthLabel(item.dueMonth)}{invoices.some((other) => other.id !== item.id && other.dueMonth === item.dueMonth) && ` · ${cardDate(item.dueDate).slice(0, 5)}`}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="card-payment-balance">
        <div><span>Em aberto nesta fatura</span><strong>{brl(outstanding)}</strong><span>Vence em {cardDate(invoice.dueDate)}</span></div>
        {outstanding > 0 && amount !== outstanding && (
          <button type="button" className="text-button" onClick={() => field("amount", amountInput(outstanding))}>
            Usar valor total
          </button>
        )}
      </div>
      <div className="form-grid">
        <label className="field">
          <span>Valor {scheduled ? "agendado" : "pago"} (R$)</span>
          <input autoFocus inputMode="decimal" required placeholder="0,00" value={values.amount} onChange={(event) => field("amount", event.target.value)} />
        </label>
        <label className="field">
          <span>Data do pagamento</span>
          <input type="date" required value={values.date} onChange={(event) => field("date", event.target.value)} />
        </label>
      </div>
      <Picker label="Conta que pagou a fatura" value={values.accountId}
        onChange={(id) => field("accountId", id)}
        options={accounts.map(({ id, name }) => ({ value: id, label: name }))}
        allowEmpty emptyLabel="Selecione a conta"
      />
      {!accounts.length && <p className="form-warning">Cadastre a conta usada para pagar esta fatura.</p>}
      {otherScheduled > 0 && (
        <p className="form-hint">Já há {brl(otherScheduled)} agendados nesta fatura. Confira os agendamentos antes de registrar outro pagamento.</p>
      )}
      {!scheduled && values.date && values.date <= invoice.periodEnd && (
        <p className="form-hint">Pagamento adiantado. A fatura fecha em {cardDate(invoice.periodEnd)}.</p>
      )}
      {amount > 0 && (
        <p className="card-payment-result" aria-live="polite">
          {amount > outstanding
            ? `O valor supera em ${brl(amount - outstanding)} o total em aberto desta fatura.`
            : `${scheduled ? "Saldo previsto após este pagamento" : "Falta pagar após este lançamento"}: ${brl(outstanding - amount)}`}
        </p>
      )}
      <details className="card-form-details" open={Boolean(existing?.title && !existing.title.startsWith("Pagamento ·")) || undefined}>
        <summary>Descrição opcional</summary>
        <label className="field">
          <span>Descrição do pagamento</span>
          <input maxLength={100} value={values.title} onChange={(event) => field("title", event.target.value)} />
        </label>
      </details>
    </>
  );
}
