"use client";
import { useRef, useState, type FormEvent } from "react";
import { Check, CreditCard, LoaderCircle, ShieldCheck, Wallet } from "lucide-react";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { brl, cardInvoiceForDueMonth, cardInvoiceForPurchaseDate, cardInvoicesFor, money, today, type Account, type CardInvoicePeriod, type State } from "@/shared/finance";
import { mutate } from "@/frontend/api";

import { toast } from "sonner";

import { monthLabel, splitIds, incomeCategories, expenseCategories } from "@/frontend/finance/presentation";
import type { Editor } from "@/frontend/finance/types";

import Picker from "@/frontend/components/finance/Picker";
import TagPicker from "@/frontend/components/finance/TagPicker";
import TransferDestination from "@/frontend/components/finance/TransferDestination";
import CardPaymentFields from "@/frontend/components/finance/CardPaymentFields";
import { createEditor } from "@/frontend/finance/editor";
import { amountInput, cardDate, cardPaymentDraft, cardPurchaseDraft, cardPurchasePreview, enteredAmount, invoiceFields } from "@/frontend/finance/card-actions";

export default function EditorDialog({ initial, state, refresh, onClose, onSaved }: { initial: Editor; state: State; refresh: () => Promise<void>; onClose: () => void; onSaved: () => void }) {
  const [editor, setEditor] = useState(initial); const [saving, setSaving] = useState(false); const [formError, setFormError] = useState("");
  const idempotencyKey = useRef(crypto.randomUUID());
  const [goalEditor, setGoalEditor] = useState<Editor>();
  const transactionMode = editor.kind === "transactions";
  const cards = state.accounts.filter((account) => account.kind === "credit");
  const cashAccounts = state.accounts.filter((account) => account.kind !== "credit");
  const linkExisting = transactionMode && editor.values.linkExisting === "true";
  const withdrawalGoal = transactionMode
    ? state.goals.find((goal) => goal.id === editor.values.fromGoalId)
    : undefined;
  const editedGoal = editor.kind === "goals"
    ? state.goals.find((goal) => goal.id === editor.id)
    : undefined;
  const lockedGoalAccount = Boolean(editedGoal?.openingReserved || (editedGoal && state.transactions.some(
    (transaction) => transaction.toGoalId === editedGoal.id || transaction.fromGoalId === editedGoal.id,
  )));
  const needsInitialFunding = editor.kind === "goals" && editor.values.accountId &&
    !editedGoal?.accountId && /[1-9]/.test(editor.values.saved);
  const destinationCard = editor?.kind === "transactions" && editor.values.type === "transfer"
    ? state.accounts.find((account) => account.id === editor.values.toId && account.kind === "credit")
    : undefined;
  const invoiceOptions = destinationCard ? cardInvoicesFor(state, destinationCard) : [];
  const invoiceFromFields = destinationCard && editor
    ? editor.values.cardInvoiceId && editor.values.cardInvoicePeriodStart && editor.values.cardInvoicePeriodEnd && editor.values.cardInvoiceDueDate
      ? {
          id: editor.values.cardInvoiceId,
          cardId: destinationCard.id,
          periodStart: editor.values.cardInvoicePeriodStart,
          periodEnd: editor.values.cardInvoicePeriodEnd,
          dueDate: editor.values.cardInvoiceDueDate,
          dueMonth: editor.values.cardInvoiceDueDate.slice(0, 7),
        }
      : editor.values.invoiceMonth
        ? cardInvoiceForDueMonth(destinationCard, editor.values.invoiceMonth)
        : cardInvoiceForPurchaseDate(destinationCard, today())
    : undefined;
  const selectedInvoice = invoiceFromFields
    ? invoiceOptions.find((invoice) => invoice.id === invoiceFromFields.id) ?? invoiceFromFields
    : undefined;
  const selectableInvoices = selectedInvoice && !invoiceOptions.some((invoice) => invoice.id === selectedInvoice.id)
    ? [...invoiceOptions, selectedInvoice]
    : invoiceOptions;
  const paymentInvoice = invoiceOptions.find((invoice) => invoice.id === selectedInvoice?.id);
  const purchaseCard = transactionMode && editor.values.type === "expense"
    ? cards.find((card) => card.id === editor.values.accountId)
    : undefined;
  const isCardPayment = Boolean(destinationCard && selectedInvoice);
  const installmentPurchase = editor.values.purchaseTerms === "installments" ||
    (!editor.values.purchaseTerms && Number(editor.values.installments) > 1);
  const purchasePreview = purchaseCard && !editor.id
    ? cardPurchasePreview(purchaseCard, editor.values.date, enteredAmount(editor.values.amount), Number(editor.values.installments))
    : undefined;
  const editedTransaction = editor?.kind === "transactions"
    ? state.transactions.find((transaction) => transaction.id === editor.id)
    : undefined;
  const editingInstallment = Boolean(editedTransaction && (editedTransaction.installments ?? 1) > 1);
  const topLevelCategories = (type: "expense" | "income") => [
    ...(type === "income" ? incomeCategories : expenseCategories).map(
      (name) => ({ value: name, label: name }),
    ),
    ...state.categories
      .filter((category) => category.type === type && !category.parentId)
      .map((category) => ({ value: category.name, label: category.name })),
  ];
  const subcategoriesFor = (categoryName: string) => {
    const parent = state.categories.find(
      (category) => category.name === categoryName && !category.parentId,
    );
    return parent
      ? state.categories
        .filter((category) => category.parentId === parent.id)
        .map((category) => ({ value: category.name, label: category.name }))
      : [];
  };
  function fields(changes: Record<string, string>) {
    if (Object.entries(changes).some(([key, value]) => editor.values[key] !== value))
      idempotencyKey.current = crypto.randomUUID();
    setEditor((current) => ({ ...current, values: { ...current.values, ...changes } }));
    setFormError("");
  }
  function field(key: string, value: string) {
    fields({ [key]: value });
  }
  function selectDestination(accountId: string, goalId: string) {
    const card = cards.find((item) => item.id === accountId);
    if (card) {
      const draft = cardPaymentDraft(state, card);
      fields({ ...draft, toGoalId: "", accountId: editor.values.accountId || draft.accountId,
        date: editor.values.date, title: editor.values.title, amount: editor.values.amount || draft.amount });
    } else fields({ toId: accountId, toGoalId: goalId });
  }
  function selectPaymentCard(card: Account) {
    const draft = cardPaymentDraft(state, card);
    fields({ ...draft, date: editor.values.date, title: editor.values.title,
      accountId: draft.accountId || editor.values.accountId, amount: suggestedPayment(draft.amount) });
  }
  function suggestedPayment(nextAmount: string) {
    const current = editor.values.amount;
    return !editor.id && (!current || current === amountInput(paymentInvoice?.outstanding ?? 0))
      ? nextAmount
      : current;
  }
  function selectPaymentInvoice(invoice: CardInvoicePeriod) {
    const balance = invoiceOptions.find((item) => item.id === invoice.id)?.outstanding ?? 0;
    fields({ ...invoiceFields(invoice), amount: suggestedPayment(balance > 0 ? amountInput(balance) : "") });
  }
  function returnToTransactions() {
    fields({
      toId: "", toGoalId: "", fromGoalId: "",
      ...(purchaseCard ? { accountId: cashAccounts[0]?.id ?? "", installments: "1", purchaseTerms: "", status: "paid" } : {}),
    });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editor || saving) return;
    setFormError("");
    setSaving(true);
    try {
      const values = editor.values;
      let data: unknown;
      if (editor.kind === "accounts")
        data = {
          name: values.name,
          kind: values.kind,
          opening: money(values.opening || "0"),
          color: values.color,
          limit: money(values.limit || "0"),
          ...(values.kind === "credit"
            ? { monthlyTarget: money(values.monthlyTarget || "0") }
            : {}),
          closing: Number(values.closing),
          due: Number(values.due),
        };
      else if (editor.kind === "transactions") {
        if (linkExisting && !values.toGoalId) throw Error("Escolha a meta que recebeu o valor.");
        if (isCardPayment && !values.accountId) throw Error("Escolha a conta usada para pagar a fatura.");
        data = {
          title: isCardPayment ? values.title.trim() || `Pagamento · ${destinationCard?.name ?? "cartão"}`.slice(0, 100) : values.title,
          amount: money(values.amount),
          type: values.type,
          category:
            values.type === "transfer" && !linkExisting ? "Transferência" : values.category,
          ...(values.subcategory ? { subcategory: values.subcategory } : {}),
          ...(splitIds(values.tags).length
            ? { tags: splitIds(values.tags) }
            : {}),
          accountId: values.accountId,
          ...(values.type === "transfer"
            ? {
                toId: values.toId,
                ...(values.toGoalId ? { toGoalId: values.toGoalId } : {}),
                ...(values.fromGoalId ? { fromGoalId: values.fromGoalId } : {}),
                ...(destinationCard && selectedInvoice
                  ? {
                      invoiceMonth: selectedInvoice.dueMonth,
                      cardInvoiceId: selectedInvoice.id,
                      cardInvoicePeriodStart: selectedInvoice.periodStart,
                      cardInvoicePeriodEnd: selectedInvoice.periodEnd,
                      cardInvoiceDueDate: selectedInvoice.dueDate,
                    }
                  : {}),
              }
            : {}),
          date: values.date,
          status: values.type === "transfer" ? "paid" : values.status,
          installments: editor.id ? 1 : Number(values.installments),
        };
      }
      else if (editor.kind === "budgets")
        data = {
          category: values.category,
          amount: money(values.amount),
          month: values.month,
        };
      else if (editor.kind === "goals")
        data = {
          name: values.name,
          target: money(values.target),
          saved: editedGoal?.accountId ? 0 : money(values.saved || "0"),
          ...(values.accountId ? { accountId: values.accountId } : {}),
          ...(needsInitialFunding && values.initialFunding ? { initialFunding: values.initialFunding } : {}),
          date: values.date,
          color: values.color,
        };
      else if (editor.kind === "recurrences")
        data = {
          title: values.title,
          amount: money(values.amount),
          type: values.type,
          category: values.category,
          ...(values.subcategory ? { subcategory: values.subcategory } : {}),
          ...(splitIds(values.tags).length
            ? { tags: splitIds(values.tags) }
            : {}),
          accountId: values.accountId,
          startDate: values.startDate,
          nextDate: values.nextDate,
          frequency: values.frequency,
          ...(values.endDate ? { endDate: values.endDate } : {}),
          active: values.active === "true",
        };
      else if (editor.kind === "incomePlans")
        data = {
          title: values.title,
          amount: money(values.amount),
          ...(values.automatic === "true"
            ? {
              accountId: values.accountId,
              dayOfMonth: Number(values.dayOfMonth),
              ...(values.nextPeriod
                ? { nextPeriod: values.nextPeriod }
                : {}),
            }
            : {}),
          startMonth: values.startMonth,
          active: values.automatic === "true" && values.active === "true",
          automatic: values.automatic === "true",
          businessDayRule: "previous_business_day",
        };
      else if (editor.kind === "categories")
        data = {
          name: values.name,
          type: values.type,
          ...(values.parentId ? { parentId: values.parentId } : {}),
          color: values.color,
        };
      else data = { name: values.name, color: values.color };
      await mutate(
        editor.kind,
        editor.id ? "PUT" : "POST",
        data,
        idempotencyKey.current,
        editor.id,
      );
      onClose();
      onSaved();
      toast.success(
        isCardPayment ? editor.values.date > today() ? "Pagamento agendado." : "Pagamento registrado."
        : purchasePreview ? `Compra registrada na fatura de ${monthLabel(purchasePreview.invoice.dueMonth)}.`
        : editor.kind === "recurrences"
          ? "Recorrência salva."
          : editor.kind === "incomePlans"
            ? "Agendamento de renda salvo."
            : "Salvo. Mais um passo dado!",
      );
      await refresh();
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Não foi possível salvar.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (<>
  <Dialog
    open
    onOpenChange={(open) => {
      if (!open && !saving) onClose();
    }}
  >
    <DialogContent className={isCardPayment || purchaseCard ? "editor-dialog card-editor-dialog" : "editor-dialog"}>
      <DialogHeader>
        {!isCardPayment && !purchaseCard && <span className="modal-kicker">SEU PRÓXIMO PEQUENO PASSO</span>}
        <DialogTitle>
          {isCardPayment ? (editor.id ? "Editar pagamento da fatura" : "Registrar pagamento da fatura")
          : purchaseCard ? (editor.id ? "Editar compra no cartão" : "Nova compra no cartão")
          : linkExisting ? "Vincular transferência" : withdrawalGoal ? "Resgatar da meta" : <>{editor?.id
            ? "Editar "
            : editor?.kind === "transactions"
              ? "Novo "
              : editor?.kind === "accounts"
                ? "Nova "
                : "Novo "}
          {editor?.kind === "transactions"
            ? "lançamento"
            : editor?.kind === "accounts"
              ? "conta ou cartão"
              : editor?.kind === "budgets"
                ? "orçamento"
                : editor?.kind === "goals"
                  ? "objetivo"
                  : editor?.kind === "recurrences"
                    ? "lançamento recorrente"
                    : editor?.kind === "incomePlans"
                      ? "recebimento automático"
                      : editor?.kind === "categories"
                        ? "categoria"
                        : "tag"}</>}
        </DialogTitle>
        <DialogDescription>
          {isCardPayment
            ? "Escolha a fatura, a conta e o valor do pagamento."
            : purchaseCard
              ? editor.id ? "Confira os dados desta compra na fatura." : "A data da compra define em qual fatura ela entra."
              : linkExisting
            ? "Selecione a meta que recebeu o valor desta transferência."
            : withdrawalGoal
              ? `O dinheiro volta para o disponível de ${state.accounts.find((account) => account.id === withdrawalGoal.accountId)?.name ?? "sua conta"}.`
              : editor?.kind === "transactions"
            ? "Confira os detalhes e pronto. Não precisa complicar."
            : editor?.kind === "recurrences"
              ? "O Clareza cuidará dos próximos lançamentos para você."
              : editor?.kind === "incomePlans"
                ? "A renda só altera o saldo quando o recebimento automático estiver ativo."
                : editor?.kind === "categories"
                  ? "Crie uma categoria ou transforme-a em subcategoria."
                  : editor?.kind === "tags"
                    ? "Use uma palavra curta para encontrar padrões depois."
                    : editor?.kind === "accounts"
                      ? "Use o saldo atual como ponto de partida."
                      : editor?.kind === "goals"
                        ? "Um nome, um valor e algo para conquistar."
                        : "Escolha uma categoria e um limite para o mês."}
        </DialogDescription>
      </DialogHeader>
      {editor && (
        <form onSubmit={save} className="editor-form">
          {linkExisting && (
            <>
              <p className="form-hint">{editedTransaction?.title}</p>
              <Picker
                label="Meta de destino"
                value={editor.values.toGoalId}
                onChange={(value) => field("toGoalId", value)}
                options={state.goals
                  .filter((goal) => goal.accountId === editor.values.toId)
                  .map((goal) => ({ value: goal.id, label: goal.name }))}
                allowEmpty
                emptyLabel="Selecione a meta"
              />
            </>
          )}
          {isCardPayment && selectedInvoice && (
            <CardPaymentFields
              values={editor.values}
              cards={cards}
              accounts={cashAccounts}
              invoice={selectedInvoice}
              invoices={selectableInvoices}
              invoiceBalance={paymentInvoice}
              existing={editedTransaction}
              onCardChange={selectPaymentCard}
              onInvoiceChange={selectPaymentInvoice}
              field={field}
            />
          )}
          {editor.kind === "transactions" && !linkExisting && !isCardPayment && (
            <>
              {!withdrawalGoal && !purchaseCard && !editor.id && cards.length > 0 && (
                <div className="card-entry-shortcuts">
                  <button type="button" className="text-button" onClick={() => fields({
                    ...cardPurchaseDraft(cards[0]), installments: "1", purchaseTerms: "",
                  })}>
                    <CreditCard size={16} /> Compra no cartão
                  </button>
                  <button type="button" className="text-button" onClick={() => fields({
                    ...cardPaymentDraft(state, cards[0]), toGoalId: "",
                  })}>
                    <Wallet size={16} /> Pagar fatura
                  </button>
                </div>
              )}
              {!withdrawalGoal && !purchaseCard && <Tabs
                value={editor.values.type}
                onValueChange={(value) => {
                  field("type", value);
                  if (value === "transfer") {
                    field("installments", "1");
                    field("status", "paid");
                  }
                  if (value === "income") {
                    field("category", "Salário");
                    field("installments", "1");
                  }
                }}
              >
                <TabsList className="w-full">
                  <TabsTrigger value="expense">Despesa</TabsTrigger>
                  <TabsTrigger value="income">Receita</TabsTrigger>
                  <TabsTrigger value="transfer">Transferência</TabsTrigger>
                </TabsList>
              </Tabs>}
              <label className="amount-input field">
                <span>
                  {editingInstallment
                    ? "Valor desta parcela"
                    : purchaseCard
                      ? "Valor total da compra"
                      : "Quanto?"}
                </span>
                <div>
                  <span>R$</span>
                  <input
                    autoFocus
                    required
                    inputMode="decimal"
                    value={editor.values.amount}
                    onChange={(event) =>
                      field("amount", event.target.value)
                    }
                    placeholder="0,00"
                    aria-label="Valor"
                  />
                </div>
              </label>
              <label className="field">
                <span>Descrição</span>
                <input
                  required
                  maxLength={100}
                  value={editor.values.title}
                  onChange={(event) => field("title", event.target.value)}
                  placeholder="Ex.: almoço, mercado, salário"
                />
              </label>
              <div className="form-grid">
                {withdrawalGoal ? (
                  <div className="field">
                    <span>Meta de origem</span>
                    <strong>{withdrawalGoal.name}</strong>
                  </div>
                ) : <Picker
                  label={
                    editor.values.type === "transfer"
                      ? "Conta de origem"
                      : purchaseCard ? "Cartão" : "Conta ou cartão"
                  }
                  value={editor.values.accountId}
                  onChange={(value) => {
                    field("accountId", value);
                    if (!purchaseCard) field("installments", "1");
                    if (editor.values.type === "transfer" && !editor.values.toGoalId && editor.values.toId === value)
                      field("toId", "");
                    if (
                      state.accounts.find((account) => account.id === value)
                        ?.kind === "credit"
                    )
                      field("status", "pending");
                  }}
                  options={state.accounts
                    .filter(
                      (account) =>
                        purchaseCard ? account.kind === "credit" : editor.values.type === "expense" ||
                        account.kind !== "credit",
                    )
                    .map((account) => ({
                      value: account.id,
                      label: account.name,
                    }))}
                  disabled={editingInstallment}
                />}
                {withdrawalGoal ? (
                  <div className="field">
                    <span>Conta de destino</span>
                    <strong>{state.accounts.find((account) => account.id === withdrawalGoal.accountId)?.name}</strong>
                  </div>
                ) : editor.values.type === "transfer" ? (
                  <TransferDestination
                    state={state}
                    sourceId={editor.values.accountId}
                    accountId={editor.values.toId}
                    goalId={editor.values.toGoalId}
                    onSelect={selectDestination}
                    onManageGoal={(goal) => setGoalEditor(createEditor(state, today().slice(0, 7), "goals", goal))}
                  />
                ) : (
                  <Picker
                    label="Categoria"
                    value={editor.values.category}
                    onChange={(value) => {
                      field("category", value);
                      field("subcategory", "");
                    }}
                    options={topLevelCategories(
                      editor.values.type === "income"
                        ? "income"
                        : "expense",
                    )}
                  />
                )}
                <label className="field">
                  <span>
                    {purchaseCard
                      ? editor.id ? "Vencimento na fatura" : "Data da compra"
                      : "Data"}
                  </span>
                  <input
                    type="date"
                    required
                    max={editor.values.type === "transfer" && (editor.values.toGoalId || withdrawalGoal) ? today() : undefined}
                    value={editor.values.date}
                    onChange={(event) => field("date", event.target.value)}
                  />
                </label>
                {editor.values.type !== "transfer" && !purchaseCard && (
                    <Picker
                      label="Situação"
                      value={editor.values.status}
                      onChange={(value) => field("status", value)}
                      options={[
                        {
                          value: "paid",
                          label:
                            editor.values.type === "income"
                              ? "Recebido"
                              : "Pago",
                        },
                        {
                          value: "pending",
                          label:
                            editor.values.type === "income"
                              ? "A receber"
                              : "A pagar",
                        },
                      ]}
                    />
                  )}
              </div>
              {purchaseCard && !editor.id && (
                <div className="card-purchase-terms">
                  <Tabs value={installmentPurchase ? "installments" : "single"}
                    onValueChange={(value) => fields({ purchaseTerms: value, installments: value === "single" ? "1" : "2" })}>
                    <TabsList aria-label="Parcelamento">
                      <TabsTrigger value="single">À vista</TabsTrigger>
                      <TabsTrigger value="installments">Parcelado</TabsTrigger>
                    </TabsList>
                  </Tabs>
                  {installmentPurchase && (
                    <label className="field">
                      <span>Parcelas</span>
                      <input type="number" aria-label="Número de parcelas" min="2" max="48" required value={editor.values.installments}
                        onChange={(event) => field("installments", event.target.value)} />
                    </label>
                  )}
                </div>
              )}
              {purchasePreview && (
                <div className="card-purchase-preview" aria-live="polite">
                  <strong>{purchasePreview.installments.length > 1 ? "Primeira parcela" : "Entra na fatura" } de {monthLabel(purchasePreview.invoice.dueMonth)}</strong>
                  <span>Vence em {cardDate(purchasePreview.invoice.dueDate)}</span>
                  {purchasePreview.installments.length > 1 && (
                    <span>
                      {purchasePreview.installments.every((amount) => amount === purchasePreview.installments[0])
                        ? `${purchasePreview.installments.length}× de ${brl(purchasePreview.installments[0])}`
                        : `Primeira de ${brl(purchasePreview.installments[0])} e última de ${brl(purchasePreview.installments[purchasePreview.installments.length - 1])}`}
                      {" · Último vencimento em "}{cardDate(purchasePreview.lastDueDate)}
                    </span>
                  )}
                </div>
              )}
              {editor.values.type !== "transfer" &&
                subcategoriesFor(editor.values.category).length > 0 && (
                  <Picker
                    label="Subcategoria"
                    value={editor.values.subcategory}
                    onChange={(value) => field("subcategory", value)}
                    options={subcategoriesFor(editor.values.category)}
                    allowEmpty
                  />
                )}
              {editor.values.type !== "transfer" &&
                state.tags.length > 0 && (
                  <TagPicker
                    tags={state.tags}
                    value={editor.values.tags}
                    onChange={(value) => field("tags", value)}
                  />
                )}
              {editingInstallment && (
                <p className="form-hint">
                  Você está alterando somente esta parcela ({editedTransaction?.installment ?? 1}/{editedTransaction?.installments}). As demais parcelas e a data original da compra serão mantidas.
                </p>
              )}
              {!state.accounts.length && (
                <p className="form-warning">
                  Cadastre uma conta na seção “Contas e cartões” antes de
                  lançar.
                </p>
              )}
            </>
          )}
          {editor.kind === "incomePlans" && (
            <>
              <label className="amount-input field">
                <span>Valor mensal planejado</span>
                <div>
                  <span>R$</span>
                  <input
                    autoFocus
                    required
                    inputMode="decimal"
                    value={editor.values.amount}
                    onChange={(event) =>
                      field("amount", event.target.value)
                    }
                    placeholder="0,00"
                  />
                </div>
              </label>
              <label className="field">
                <span>Descrição</span>
                <input
                  required
                  maxLength={100}
                  value={editor.values.title}
                  onChange={(event) => field("title", event.target.value)}
                  placeholder="Ex.: salário, pró-labore"
                />
              </label>
              <div className="form-grid">
                <label className="field">
                  <span>Dia fixo do recebimento</span>
                  <input
                    type="number"
                    min="1"
                    max="31"
                    required={editor.values.automatic === "true"}
                    value={editor.values.dayOfMonth}
                    onChange={(event) =>
                      field("dayOfMonth", event.target.value)
                    }
                  />
                </label>
                <label className="field">
                  <span>Começa em</span>
                  <input
                    type="month"
                    required
                    value={editor.values.startMonth}
                    onChange={(event) =>
                      field("startMonth", event.target.value)
                    }
                  />
                </label>
              </div>
              <Picker
                label="Conta de destino"
                value={editor.values.accountId}
                onChange={(value) => field("accountId", value)}
                options={state.accounts
                  .filter((account) => account.kind !== "credit")
                  .map((account) => ({
                    value: account.id,
                    label: account.name,
                  }))}
                allowEmpty
              />
              <Picker
                label="Automação"
                value={editor.values.automatic}
                onChange={(value) => {
                  field("automatic", value);
                  field("active", value === "true" ? "true" : "false");
                }}
                options={[
                  { value: "false", label: "Só planejamento" },
                  { value: "true", label: "Lançar automaticamente" },
                ]}
              />
              {editor.values.automatic === "true" && (
                <Picker
                  label="Status"
                  value={editor.values.active}
                  onChange={(value) => field("active", value)}
                  options={[
                    { value: "true", label: "Ativo" },
                    { value: "false", label: "Pausado" },
                  ]}
                />
              )}
              <p className="form-hint">
                Se o dia cair em fim de semana ou feriado do calendário
                brasileiro, o lançamento será antecipado para o último dia
                útil anterior.
              </p>
            </>
          )}
          {editor.kind === "recurrences" && (
            <>
              <label className="amount-input field">
                <span>Valor recorrente</span>
                <div>
                  <span>R$</span>
                  <input
                    autoFocus
                    required
                    inputMode="decimal"
                    value={editor.values.amount}
                    onChange={(event) =>
                      field("amount", event.target.value)
                    }
                    placeholder="0,00"
                  />
                </div>
              </label>
              <label className="field">
                <span>Descrição</span>
                <input
                  required
                  maxLength={100}
                  value={editor.values.title}
                  onChange={(event) => field("title", event.target.value)}
                  placeholder="Ex.: aluguel, salário, streaming"
                />
              </label>
              <Tabs
                value={editor.values.type}
                onValueChange={(value) => {
                  field("type", value);
                  field(
                    "category",
                    value === "income" ? "Salário" : "Moradia",
                  );
                  field("subcategory", "");
                }}
              >
                <TabsList className="w-full">
                  <TabsTrigger value="expense">Despesa</TabsTrigger>
                  <TabsTrigger value="income">Receita</TabsTrigger>
                </TabsList>
              </Tabs>
              <div className="form-grid">
                <Picker
                  label="Conta ou cartão"
                  value={editor.values.accountId}
                  onChange={(value) => field("accountId", value)}
                  options={state.accounts.map((account) => ({
                    value: account.id,
                    label: account.name,
                  }))}
                />
                <Picker
                  label="Frequência"
                  value={editor.values.frequency}
                  onChange={(value) => field("frequency", value)}
                  options={[
                    { value: "weekly", label: "Toda semana" },
                    { value: "monthly", label: "Todo mês" },
                    { value: "yearly", label: "Todo ano" },
                  ]}
                />
              </div>
              <div className="form-grid">
                <Picker
                  label="Categoria"
                  value={editor.values.category}
                  onChange={(value) => {
                    field("category", value);
                    field("subcategory", "");
                  }}
                  options={topLevelCategories(
                    editor.values.type === "income" ? "income" : "expense",
                  )}
                />
                <label className="field">
                  <span>Primeiro lançamento</span>
                  <input
                    type="date"
                    required
                    value={editor.values.nextDate}
                    onChange={(event) => {
                      field("nextDate", event.target.value);
                      field("startDate", event.target.value);
                    }}
                  />
                </label>
              </div>
              {subcategoriesFor(editor.values.category).length > 0 && (
                <Picker
                  label="Subcategoria"
                  value={editor.values.subcategory}
                  onChange={(value) => field("subcategory", value)}
                  options={subcategoriesFor(editor.values.category)}
                  allowEmpty
                />
              )}
              {state.tags.length > 0 && (
                <TagPicker
                  tags={state.tags}
                  value={editor.values.tags}
                  onChange={(value) => field("tags", value)}
                />
              )}
              <label className="field">
                <span>
                  Repetir até <small>(opcional)</small>
                </span>
                <input
                  type="date"
                  value={editor.values.endDate}
                  onChange={(event) => field("endDate", event.target.value)}
                />
              </label>
              <Picker
                label="Estado"
                value={editor.values.active}
                onChange={(value) => field("active", value)}
                options={[
                  { value: "true", label: "Ativa" },
                  { value: "false", label: "Pausada" },
                ]}
              />
            </>
          )}
          {editor.kind === "accounts" && (
            <>
              <label className="field">
                <span>Nome da conta ou cartão</span>
                <input
                  autoFocus
                  required
                  maxLength={100}
                  value={editor.values.name}
                  onChange={(event) => field("name", event.target.value)}
                  placeholder="Ex.: conta principal"
                />
              </label>
              <Picker
                label="Tipo"
                value={editor.values.kind}
                onChange={(value) => field("kind", value)}
                options={[
                  { value: "checking", label: "Conta bancária" },
                  { value: "cash", label: "Dinheiro / carteira" },
                  { value: "credit", label: "Cartão de crédito" },
                ]}
              />
              <label className="field">
                <span>
                  {editor.values.kind === "credit"
                    ? "Saldo inicial (negativo se houver dívida)"
                    : "Saldo inicial (R$)"}
                </span>
                <input
                  required
                  inputMode="decimal"
                  value={editor.values.opening}
                  onChange={(event) => field("opening", event.target.value)}
                />
              </label>
              {editor.values.kind === "credit" && (
                <>
                  <label className="field">
                    <span>Limite do cartão (R$)</span>
                    <input
                      required
                      inputMode="decimal"
                      value={editor.values.limit}
                      onChange={(event) =>
                        field("limit", event.target.value)
                      }
                    />
                  </label>
                  <label className="field">
                    <span>Meta pessoal por fatura (R$)</span>
                    <input
                      inputMode="decimal"
                      value={editor.values.monthlyTarget}
                      onChange={(event) =>
                        field("monthlyTarget", event.target.value)
                      }
                      placeholder="Opcional"
                    />
                    <small>
                      Escolha uma referência de gastos para cada fatura. Essa meta não altera o limite do banco.
                    </small>
                  </label>
                  <div className="form-grid">
                    <label className="field">
                      <span>Dia de fechamento</span>
                      <input
                        type="number"
                        min="1"
                        max="31"
                        required
                        value={editor.values.closing}
                        onChange={(event) =>
                          field("closing", event.target.value)
                        }
                      />
                    </label>
                    <label className="field">
                      <span>Dia de vencimento</span>
                      <input
                        type="number"
                        min="1"
                        max="31"
                        required
                        value={editor.values.due}
                        onChange={(event) =>
                          field("due", event.target.value)
                        }
                      />
                    </label>
                  </div>
                </>
              )}
              <label className="field color-field">
                <span>Cor de identificação</span>
                <input
                  type="color"
                  value={editor.values.color}
                  onChange={(event) => field("color", event.target.value)}
                />
              </label>
            </>
          )}
          {editor.kind === "budgets" && (
            <>
              <Picker
                label="Categoria"
                value={editor.values.category}
                onChange={(value) => field("category", value)}
                options={topLevelCategories("expense")}
              />
              <label className="field">
                <span>Limite planejado (R$)</span>
                <input
                  autoFocus
                  required
                  inputMode="decimal"
                  value={editor.values.amount}
                  onChange={(event) => field("amount", event.target.value)}
                  placeholder="Ex.: 600,00"
                />
              </label>
              <label className="field">
                <span>Mês</span>
                <input
                  type="month"
                  required
                  value={editor.values.month}
                  onChange={(event) => field("month", event.target.value)}
                />
              </label>
            </>
          )}
          {editor.kind === "goals" && (
            <>
              <label className="field">
                <span>Nome da meta</span>
                <input
                  autoFocus
                  required
                  maxLength={100}
                  value={editor.values.name}
                  onChange={(event) => field("name", event.target.value)}
                  placeholder="Ex.: minha reserva de emergência"
                />
              </label>
              <div className="form-grid">
                <label className="field">
                  <span>Quero alcançar (R$)</span>
                  <input
                    required
                    inputMode="decimal"
                    value={editor.values.target}
                    onChange={(event) =>
                      field("target", event.target.value)
                    }
                    placeholder="10.000,00"
                  />
                </label>
                {!editedGoal?.accountId && <label className="field">
                  <span>Já tenho guardado (R$)</span>
                  <input
                    required
                    inputMode="decimal"
                    value={editor.values.saved}
                    onChange={(event) => field("saved", event.target.value)}
                  />
                </label>}
              </div>
              <Picker
                label="Conta da meta"
                value={editor.values.accountId}
                onChange={(value) => { field("accountId", value); field("initialFunding", ""); }}
                options={state.accounts.filter((account) => account.kind !== "credit")
                  .map((account) => ({ value: account.id, label: account.name }))}
                allowEmpty
                emptyLabel="Sem vínculo"
                disabled={lockedGoalAccount}
              />
              {needsInitialFunding && (
                <label className="field">
                  <span>O valor guardado já está no saldo cadastrado?</span>
                  <select required value={editor.values.initialFunding ?? ""} onChange={(event) => field("initialFunding", event.target.value)}>
                    <option value="">Selecione</option>
                    <option value="account">Sim, reservar parte do saldo disponível</option>
                    <option value="separate">Não, informar como saldo inicial da caixinha</option>
                  </select>
                </label>
              )}
              <label className="field">
                <span>Data do objetivo</span>
                <input
                  type="date"
                  required
                  value={editor.values.date}
                  onChange={(event) => field("date", event.target.value)}
                />
              </label>
              <label className="field color-field">
                <span>Cor da meta</span>
                <input
                  type="color"
                  value={editor.values.color}
                  onChange={(event) => field("color", event.target.value)}
                />
              </label>
            </>
          )}
          {editor.kind === "categories" && (
            <>
              <label className="field">
                <span>Nome</span>
                <input
                  autoFocus
                  required
                  maxLength={100}
                  value={editor.values.name}
                  onChange={(event) => field("name", event.target.value)}
                  placeholder="Ex.: Pets, Cursos, Renda extra"
                />
              </label>
              <Picker
                label="Tipo"
                value={editor.values.type}
                onChange={(value) => {
                  field("type", value);
                  field("parentId", "");
                }}
                options={[
                  { value: "expense", label: "Categoria de saída" },
                  { value: "income", label: "Categoria de entrada" },
                ]}
              />
              <Picker
                label="Categoria pai (opcional)"
                value={editor.values.parentId}
                onChange={(value) => field("parentId", value)}
                options={state.categories
                  .filter(
                    (category) =>
                      category.type === editor.values.type &&
                      !category.parentId,
                  )
                  .map((category) => ({
                    value: category.id,
                    label: category.name,
                  }))}
                allowEmpty
              />
              <label className="field color-field">
                <span>Cor</span>
                <input
                  type="color"
                  value={editor.values.color}
                  onChange={(event) => field("color", event.target.value)}
                />
              </label>
            </>
          )}
          {editor.kind === "tags" && (
            <>
              <label className="field">
                <span>Nome da tag</span>
                <input
                  autoFocus
                  required
                  maxLength={60}
                  value={editor.values.name}
                  onChange={(event) => field("name", event.target.value)}
                  placeholder="Ex.: trabalho, viagem, família"
                />
              </label>
              <label className="field color-field">
                <span>Cor</span>
                <input
                  type="color"
                  value={editor.values.color}
                  onChange={(event) => field("color", event.target.value)}
                />
              </label>
            </>
          )}
          {formError && (
            <p role="alert" className="form-error">
              {formError}
            </p>
          )}
          <div className="form-footer">
            {!editor.id && !initial.values.cardIntent && (isCardPayment || purchaseCard) && (
              <button className="text-button" type="button" disabled={saving} onClick={returnToTransactions}>
                Outros lançamentos
              </button>
            )}
            <button
              type="button"
              className="secondary-button"
              disabled={saving}
              onClick={onClose}
            >
              Cancelar
            </button>
            <button
              className="primary-button"
              disabled={
                saving ||
                (isCardPayment && !editor.values.accountId) ||
                (linkExisting && !editor.values.toGoalId) ||
                (transactionMode && editor.values.type === "transfer" && !editor.values.toId) ||
                ((editor.kind === "transactions" ||
                  editor.kind === "recurrences" ||
                  editor.kind === "incomePlans") &&
                  !state.accounts.length)
              }
              type="submit"
            >
              {saving ? (
                <LoaderCircle className="spin" size={17} />
              ) : (
                <Check size={17} />
              )}{" "}
              {saving ? "Salvando…"
                : isCardPayment ? editor.values.date > today() ? "Agendar pagamento" : "Salvar pagamento"
                : purchaseCard ? "Salvar compra"
                : linkExisting ? "Vincular" : withdrawalGoal ? "Resgatar" : "Salvar"}
            </button>
          </div>
          {!isCardPayment && !purchaseCard && <p className="form-reassurance">
            <ShieldCheck size={14} /> Seus registros ficam no seu espaço
            privado.
          </p>}
        </form>
      )}
    </DialogContent>
  </Dialog>
  {goalEditor && (
    <EditorDialog
      initial={goalEditor}
      state={state}
      refresh={refresh}
      onSaved={() => setGoalEditor(undefined)}
      onClose={() => setGoalEditor(undefined)}
    />
  )}
  </>);
}
