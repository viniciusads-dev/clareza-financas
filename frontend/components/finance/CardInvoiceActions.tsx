"use client";

import { Plus, Wallet } from "lucide-react";
import { cardPaymentDraft, cardPurchaseDraft } from "@/frontend/finance/card-actions";
import type { PageProps } from "@/frontend/finance/types";
import type { Account, CardInvoice, State } from "@/shared/finance";

export default function CardInvoiceActions({ state, card, invoice, openEditor }: {
  state: State;
  card: Account;
  invoice?: CardInvoice;
  openEditor: PageProps["openEditor"];
}) {
  const canPay = Boolean(invoice?.outstanding && state.accounts.some((account) => account.kind !== "credit"));
  return (
    <div className="card-invoice-actions">
      <button type="button" className={canPay ? "secondary-button" : "primary-button"} onClick={() => openEditor("transactions", undefined, cardPurchaseDraft(card))}>
        <Plus size={16} /> Nova compra
      </button>
      {canPay && (
        <button type="button" className="primary-button" onClick={() => openEditor("transactions", undefined, cardPaymentDraft(state, card, invoice))}>
          <Wallet size={16} /> Registrar pagamento
        </button>
      )}
    </div>
  );
}
