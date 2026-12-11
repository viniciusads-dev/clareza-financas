"use client";
import { memo, useMemo, type CSSProperties } from "react";
import { ArrowDownLeft, ArrowRight, ArrowUpRight, Bell, CalendarDays, CheckCircle2, CircleAlert, Eye, EyeOff, Lightbulb, Plus, Sparkles, Wallet } from "lucide-react";

import { Progress } from "@/components/ui/progress";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

import { Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { brl, cardInvoicesFor } from "@/shared/finance";

import { monthLabel, categoryColorFor, shortDate } from "@/frontend/finance/presentation";
import { ALL_ACCOUNTS, type AlertItem, type PageProps } from "@/frontend/finance/types";
import Empty from "@/frontend/components/finance/Empty";

import TransactionTable from "@/frontend/components/finance/TransactionTable";
import GoalCard from "@/frontend/components/finance/GoalCard";
import AgendaRow from "@/frontend/components/finance/AgendaRow";
import QuickEntry from "@/frontend/components/finance/QuickEntry";
import CardInvoiceActions from "@/frontend/components/finance/CardInvoiceActions";

import { overviewModel } from "./overview-model";

function OverviewPage({ state, month, hidden, focus, openEditor, askDelete, setView, preference, uiSession, quickVersion, overviewAccountId, setOverviewAccountId }: Pick<PageProps, "state" | "month" | "hidden" | "focus" | "openEditor" | "askDelete" | "setView" | "preference" | "uiSession" | "quickVersion" | "overviewAccountId" | "setOverviewAccountId">) {
  function displayMoney(value: number) {
    return hidden ? "R$ •••••" : brl(value);
  }
  function privacyChart(label: string, className = "") {
    return (
      <div
        className={`privacy-chart-placeholder ${className}`.trim()}
        role="img"
        aria-label={`${label}. Valores ocultos enquanto a proteção estiver ativa.`}
      >
        <EyeOff size={18} aria-hidden="true" />
        <span>Gráfico oculto</span>
        <small>Mostre os valores para visualizar os detalhes.</small>
      </div>
    );
  }
  const categoryColor = (name: string) => categoryColorFor(state, name);
  const selectedAccountId = overviewAccountId ?? ALL_ACCOUNTS;
  const updateAccount = setOverviewAccountId ?? (() => {});
  const { stats, cash, cashReserved, cashAvailable, goalSavings, cardDebt, cashPending, cardLimitAvailable, projection, categoryData, monthlyBudgets, agendaItems, alerts, insights, chartData, selectedAccount, selectedInvoice } = useMemo(
    () => overviewModel(state, month, selectedAccountId),
    [state, month, selectedAccountId],
  );
  const headlineBalance = selectedAccount?.kind === "credit"
    ? cardLimitAvailable ?? 0
    : cash;
  const cardInvoice = useMemo(() => selectedAccount?.kind === "credit"
    ? cardInvoicesFor(state, selectedAccount).find((invoice) => invoice.dueMonth === month)
    : undefined, [state, selectedAccount, month]);
  const recentTransactions = useMemo(() => [...stats.tx].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5), [stats.tx]);
  const alertCard = (alert: AlertItem) => (
    <div className={`alert-item ${alert.tone}`} key={alert.id}>
      <span className="alert-icon">
        {alert.tone === "warning" ? (
          <CircleAlert size={17} />
        ) : (
          <CheckCircle2 size={17} />
        )}
      </span>
      <div>
        <strong>{alert.title}</strong>
        <p>{alert.detail}</p>
      </div>
    </div>
  );
  return (
    <>
      <section className="overview-filter" aria-label="Visualização da visão geral por conta">
        <div className="overview-filter-intro">
          <span className="overview-filter-icon" aria-hidden="true">
            <Wallet size={18} />
          </span>
          <div>
            <span className="overview-filter-label">VISUALIZAÇÃO POR CONTA</span>
            <strong>
              {selectedAccount
                ? `Visão de ${selectedAccount.name}`
                : "Visão consolidada"}
            </strong>
            <p>
              {selectedAccount
                ? "Os indicadores abaixo consideram apenas esta conta."
                : "Veja o panorama de todas as suas contas e cartões."}
            </p>
          </div>
        </div>
        <div className="overview-filter-control">
          <label htmlFor="overview-account-filter">Ver por conta</label>
          <NativeSelect
            id="overview-account-filter"
            className="overview-filter-select"
            value={selectedAccount ? selectedAccount.id : ALL_ACCOUNTS}
            onChange={(event) => updateAccount(event.target.value)}
            aria-label="Selecionar conta para a visão geral"
          >
            <NativeSelectOption value={ALL_ACCOUNTS}>
              Todas as contas
            </NativeSelectOption>
            {state.accounts.map((account) => (
              <NativeSelectOption value={account.id} key={account.id}>
                {account.name} · {account.kind === "credit" ? "Cartão" : account.kind === "cash" ? "Carteira" : "Conta"}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </section>
      <section className="summary-grid">
        <article className="balance-card">
          <div className="card-eyebrow">
            <Wallet size={17} />
            <span>
              {selectedAccount?.kind === "credit"
                ? "Limite disponível"
                : selectedAccount
                  ? "Saldo real nesta conta"
                  : "Saldo real nas contas"}
            </span>
            <button
              className="icon-button"
              onClick={() => preference("hidden", !hidden)}
              aria-label="Alternar visibilidade do saldo"
            >
              {hidden ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          </div>
          <div
            className={`big-balance ${headlineBalance < 0 ? "negative" : ""}`}
          >
            {displayMoney(headlineBalance)}
          </div>
          <div className="balance-note">
            <span className="balance-status">
              <span />
              {selectedAccount?.kind === "credit"
                ? headlineBalance >= 0
                  ? "Limite restante para novas compras"
                  : "O limite foi ultrapassado; revise a fatura"
                : headlineBalance >= 0
                  ? selectedAccount
                    ? "Movimentações pagas até hoje, sem descontar pendências."
                    : "Soma do dinheiro nas contas e carteira até hoje."
                  : "O saldo registrado está abaixo de zero."}
            </span>
          </div>
          {selectedAccount?.kind !== "credit" && (
            <div className="balance-bottom balance-reserves">
              <span>Disponível <strong>{displayMoney(cashAvailable)}</strong></span>
              <span>Guardado em metas <strong>{displayMoney(cashReserved)}</strong></span>
            </div>
          )}
          <div className="balance-bottom">
            {selectedAccount?.kind === "credit" ? (
              <>
                <span>
                  Fatura de {monthLabel(month)} <strong>{displayMoney(selectedInvoice)}</strong>
                </span>
                <span title="Dívida total, incluindo parcelas futuras.">
                  Dívida total <strong>{displayMoney(cardDebt)}</strong>
                </span>
              </>
            ) : selectedAccount ? (
              <>
                <span>
                  Despesas pendentes <strong>{displayMoney(cashPending)}</strong>
                </span>
                <span title="Estimativa separada do saldo real, com movimentos previstos para os próximos 30 dias.">
                  Saldo projetado em 30 dias <strong>{displayMoney(projection?.projectedBalance ?? cashAvailable)}</strong>
                </span>
              </>
            ) : (
              <>
                <span>
                  Despesas pendentes <strong>{displayMoney(cashPending)}</strong>
                </span>
                <span title="Inclui faturas atuais e parcelas futuras. Não é descontado do saldo real acima.">
                  Dívida total dos cartões <strong>{displayMoney(cardDebt)}</strong>
                </span>
              </>
            )}
          </div>
          {selectedAccount?.kind === "credit" &&
            <CardInvoiceActions state={state} card={selectedAccount} invoice={cardInvoice} openEditor={openEditor} />}
        </article>
        <article className="metric-card">
          <span className="metric-icon green">
            <ArrowDownLeft size={22} />
          </span>
          <span className="metric-label">Receitas do mês</span>
          <strong>{displayMoney(stats.income)}</strong>
          <p>Recebidas e previstas</p>
          <div className="metric-rule green-rule" />
          <span className="metric-foot">Tudo que entra</span>
        </article>
        <article className="metric-card">
          <span className="metric-icon orange">
            <ArrowUpRight size={22} />
          </span>
          <span className="metric-label">Despesas do mês</span>
          <strong>{displayMoney(stats.expense)}</strong>
          <p>Pagas e previstas</p>
          <div className="metric-rule orange-rule" />
          <span className="metric-foot">
            Inclui parcelas com vencimento
          </span>
        </article>
      </section>
      {!focus && projection && (
        <section className="panel secondary cashflow-projection" aria-label="Fluxo de caixa projetado">
          <div className="section-head cashflow-section-head">
            <div>
              <h2><CalendarDays size={17} /> Fluxo de caixa projetado</h2>
              <p>Próximos 30 dias a partir do saldo disponível. Esta estimativa não reduz o saldo real de hoje.</p>
            </div>
            <span className="cashflow-badge">PROJEÇÃO</span>
          </div>
          <div className="cashflow-summary">
            <div>
              <span>Entradas previstas</span>
              <strong className="cashflow-positive">{displayMoney(projection.income)}</strong>
            </div>
            <div>
              <span>Saídas previstas</span>
              <strong className="cashflow-negative">{displayMoney(projection.expense)}</strong>
            </div>
            <div className={projection.projectedBalance < 0 ? "cashflow-ending negative" : "cashflow-ending"}>
              <span>Saldo projetado em {shortDate(projection.endDate)}</span>
              <strong>{displayMoney(projection.projectedBalance)}</strong>
            </div>
          </div>
          {projection.days.length ? (
            <div className="cashflow-days">
              {projection.days.map((day) => (
                <div className="cashflow-day" key={day.date}>
                  <div className="cashflow-day-head">
                    <strong>{day.date === projection.asOf ? "Hoje" : shortDate(day.date)}</strong>
                    <span>Saldo ao fim do dia <b>{displayMoney(day.balance)}</b></span>
                  </div>
                  <div className="cashflow-items">
                    {day.items.map((item) => (
                      <div className="cashflow-item" key={item.id}>
                        <span className={`cashflow-direction ${item.direction}`}>
                          {item.direction === "income" ? <ArrowDownLeft size={15} /> : <ArrowUpRight size={15} />}
                        </span>
                        <div className="cashflow-item-copy">
                          <strong>{item.title}</strong>
                          <span>
                            {item.overdue ? "Vencido" : item.source === "recurrence" ? "Recorrente" : item.source === "income-plan" ? "Entrada automática" : item.source === "card-invoice" ? "Fatura do cartão" : item.source === "transfer" ? "Transferência" : "Lançamento previsto"}
                            {item.accountName ? ` · ${item.accountName}` : ""}
                          </span>
                        </div>
                        <strong className={`cashflow-amount ${item.direction}`}>
                          {item.direction === "income" ? "+" : "−"}{displayMoney(item.amount)}
                        </strong>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="cashflow-empty">Nenhuma entrada ou saída com data prevista neste período.</p>
          )}
          <p className="cashflow-note">
            {selectedAccount
              ? "Considera movimentos datados desta conta. Planos de renda sem data e faturas sem conta de pagamento ficam fora desta projeção."
              : "Inclui faturas de cartão com vencimento no período. Planos de renda sem data ficam fora; transferências entre suas contas não alteram o total consolidado."}
          </p>
        </section>
      )}
      <QuickEntry key={quickVersion} openEditor={openEditor} uiSession={uiSession} />
      {alerts.length > 0 && (
        <section className="panel alert-panel">
          <div className="section-head">
            <div>
              <h2>
                <Bell size={17} /> Alertas para você
              </h2>
              <p>Pequenos lembretes para manter o controle.</p>
            </div>
            <span className="mini-badge">{alerts.length}</span>
          </div>
          <div className="alert-grid">
            {alerts.slice(0, 3).map(alertCard)}
          </div>
        </section>
      )}
      <div className="dashboard-grid">
        <div className="main-column">
          <section className="panel spending-panel">
            <div className="section-head">
              <div>
                <h2>Para onde foi seu dinheiro</h2>
                <p>
                  {selectedAccount
                    ? `Despesas de ${selectedAccount.name} em ${monthLabel(month)}`
                    : `Despesas acumuladas em ${monthLabel(month)}`}
                </p>
              </div>
              <span className="mini-badge">
                {hidden ? "Detalhes ocultos" : `${categoryData.length} categorias`}
              </span>
            </div>
            {categoryData.length ? (
                <div className="spending-content">
                  <div className="donut-wrapper">
                    {hidden ? privacyChart("Despesas por categoria") : (
                      <ResponsiveContainer width="100%" height={220}>
                        <PieChart>
                          <Pie
                            data={categoryData}
                            dataKey="value"
                            nameKey="name"
                            innerRadius={68}
                            outerRadius={95}
                            paddingAngle={3}
                          >
                            {categoryData.map((category) => (
                              <Cell
                                key={category.name}
                                fill={categoryColor(category.name)}
                              />
                            ))}
                          </Pie>
                          <Tooltip
                            formatter={(value) => brl(Number(value))}
                          />
                        </PieChart>
                      </ResponsiveContainer>
                    )}
                  <div className="donut-center">
                    <span>Total</span>
                    <strong>{displayMoney(stats.expense)}</strong>
                  </div>
                </div>
                <div className="category-legend">
                  {categoryData.slice(0, 5).map((category) => (
                    <div key={category.name}>
                      <span>
                        <i
                          style={{
                            background: categoryColor(
                              category.name,
                            ),
                          }}
                        />
                        {category.name}
                      </span>
                      <strong>
                        {displayMoney(category.value)}
                      </strong>
                      <small>
                        {hidden ? "••" : `${Math.round(
                          (category.value / Math.max(1, stats.expense)) * 100,
                        )}%`}
                      </small>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <Empty
                title={selectedAccount ? `Ainda não há gastos em ${selectedAccount.name} neste mês.` : "Ainda não há gastos neste mês."}
                text="Registre o próximo movimento para começar a enxergar seus padrões."
              />
            )}
          </section>
          <section className="panel chart-panel">
            <div className="section-head">
              <div>
                <h2>Fluxo do mês</h2>
                <p>
                  {selectedAccount
                    ? `Receitas e despesas de ${selectedAccount.name}`
                    : "Receitas e despesas acumuladas"}
                </p>
              </div>
              <div className="chart-legend">
                <span>
                  <i className="green-dot" />
                  Receitas
                </span>
                <span>
                  <i className="orange-dot" />
                  Despesas
                </span>
              </div>
            </div>
            {hidden ? privacyChart("Fluxo do mês", "flow-chart-placeholder") : (
              <ResponsiveContainer width="100%" height={190}>
                <AreaChart data={chartData}>
                  <defs>
                    <linearGradient id="incomeFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#65b589" stopOpacity={0.25} />
                      <stop offset="100%" stopColor="#65b589" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="expenseFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#dba66e" stopOpacity={0.2} />
                      <stop offset="100%" stopColor="#dba66e" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} stroke="#edf1ed" />
                  <XAxis dataKey="day" tickLine={false} axisLine={false} tick={{ fontSize: 10, fill: "#9aa69b" }} interval={4} />
                  <YAxis hide />
                  <Tooltip formatter={(value) => brl(Math.round(Number(value) * 100))} />
                  <Area type="monotone" dataKey="income" stroke="#57ab7d" fill="url(#incomeFill)" strokeWidth={2} name="Receitas" />
                  <Area type="monotone" dataKey="expense" stroke="#d8a165" fill="url(#expenseFill)" strokeWidth={2} name="Despesas" />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </section>
          <section className="panel recent-panel">
            <div className="section-head">
              <div>
                <h2>Últimos lançamentos</h2>
                <p>
                  {selectedAccount
                    ? `Movimentos de ${selectedAccount.name} em ${monthLabel(month)}`
                    : "Um olhar rápido no seu mês"}
                </p>
              </div>
              <button
                className="text-button"
                onClick={() => {
                  uiSession.setTransactions({ search: "", filter: "all", page: 1 });
                  setView("transactions");
                }}
              >
                Ver todos <ArrowRight size={15} />
              </button>
            </div>
            {stats.tx.length ? (
              <TransactionTable rows={recentTransactions} state={state} hidden={hidden} openEditor={openEditor} askDelete={askDelete} compact />
            ) : (
              <Empty
                title="Ainda sem lançamentos."
                text="Comece pelo próximo café, almoço ou pagamento."
              />
            )}
          </section>
        </div>
        <aside className="right-column">
          <section className="panel agenda">
            <div className="section-head">
              <div>
                <h2>Próximos compromissos</h2>
                <p>
                  {selectedAccount
                    ? `Próximos compromissos de ${selectedAccount.name}`
                    : "Até os próximos 30 dias"}
                </p>
              </div>
              <CalendarDays size={18} />
            </div>
            {agendaItems.length ? (
              agendaItems.slice(0, 4).map(item => <AgendaRow key={item.id} item={item} hidden={hidden} />)
            ) : (
              <div className="agenda-empty">
                <CheckCircle2 size={24} />
                <p>
                  {selectedAccount
                    ? "Nenhum compromisso pendente nesta conta."
                    : "Nenhuma conta pendente por aqui."}
                </p>
              </div>
            )}
            <button
              className="agenda-link"
              onClick={() => setView("agenda")}
            >
              Abrir agenda completa <ArrowRight size={16} />
            </button>
          </section>
          <section className="panel insights-panel">
            <div className="section-head">
              <div>
                <h2>
                  <Sparkles size={17} /> Insights automáticos
                </h2>
                <p>Leituras simples, sem julgamento.</p>
              </div>
              <Lightbulb size={18} />
            </div>
            {insights.map((insight) => (
              <div className="insight-item" key={insight.id}>
                <span>
                  <insight.icon size={17} />
                </span>
                <div>
                  <strong>{insight.title}</strong>
                  <p>{insight.detail}</p>
                </div>
              </div>
            ))}
          </section>
          {!focus && (<section className="panel secondary budget-overview">
            <div className="section-head">
              <div>
                <h2>De olho no orçamento</h2>
                {selectedAccount && (
                  <p>Gastos desta conta frente aos limites gerais.</p>
                )}
              </div>
              <button
                className="icon-button"
                aria-label="Ver orçamentos"
                onClick={() => setView("budgets")}
              >
                <ArrowUpRight size={19} />
              </button>
            </div>
            {monthlyBudgets.length ? (
              monthlyBudgets.slice(0, 3).map((budget) => {
                const spent =
                  categoryData.find(
                    (category) => category.name === budget.category,
                  )?.value ?? 0;
                const percentage = Math.round(
                  (spent / budget.amount) * 100,
                );
                return (
                  <div className="budget-mini" key={budget.id}>
                    <div>
                      <span>{budget.category}</span>
                      <strong>{hidden ? "••" : `${percentage}%`}</strong>
                    </div>
                    <Progress
                      value={hidden ? 0 : Math.min(100, percentage)}
                      aria-label={hidden ? "Progresso oculto" : `Orçamento em ${percentage}%`}
                      style={
                        {
                          "--progress-color":
                            percentage > 100
                              ? "#c65b48"
                              : categoryColor(budget.category),
                        } as CSSProperties
                      }
                    />
                    <small>
                      {displayMoney(spent)} de{" "}
                      {displayMoney(budget.amount)}
                    </small>
                  </div>
                );
              })
            ) : (
              <p className="soft-text">
                Defina um valor por categoria para acompanhar seus
                limites.
              </p>
            )}
          </section>)}
        </aside>
      </div>
      {!focus && (<section className="panel goals-overview secondary">
        <div className="section-head">
          <div>
            <h2>Seus próximos motivos para guardar</h2>
            <p>Agora com uma sugestão mensal para cada meta.</p>
          </div>
          <button
            className="text-button"
            onClick={() => setView("goals")}
          >
            Minhas metas <ArrowRight size={15} />
          </button>
        </div>
        {state.goals.length ? (
          <div className="goals-grid">
            {state.goals.slice(0, 2).map(goal => <GoalCard
              key={goal.id}
              goal={goal}
              saved={goalSavings[goal.id]}
              accountName={state.accounts.find((account) => account.id === goal.accountId)?.name}
              hidden={hidden}
              openEditor={openEditor}
              askDelete={askDelete}
            />)}
          </div>
        ) : (
          <Empty
            title="O que você quer conquistar?"
            text="Uma reserva, uma viagem ou um plano só seu."
            action={
              <button
                className="text-button"
                onClick={() => openEditor("goals")}
              >
                Criar uma meta <Plus size={16} />
              </button>
            }
          />
        )}
      </section>)}
    </>
  );
}

// Opening a dialog should not render the dashboard's charts again.
export default memo(OverviewPage);
