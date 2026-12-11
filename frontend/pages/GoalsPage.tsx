"use client";

import type { PageProps } from "@/frontend/finance/types";
import Empty from "@/frontend/components/finance/Empty";

import GoalCard from "@/frontend/components/finance/GoalCard";
import { goalSavings } from "@/shared/finance";

export default function GoalsPage({ state, hidden, openEditor, askDelete }: Pick<PageProps, "state" | "hidden" | "openEditor" | "askDelete">) {
  const saved = goalSavings(state);
  const goalsWithHistory = new Set(state.transactions.flatMap(({ toGoalId, fromGoalId }) => [toGoalId, fromGoalId]));

  return (
    <>
      <div className="goals-grid standalone-goals">
        {state.goals.map((goal) => (
          <GoalCard
            key={goal.id}
            goal={goal}
            saved={saved[goal.id]}
            accountName={state.accounts.find((account) => account.id === goal.accountId)?.name}
            hidden={hidden}
            openEditor={openEditor}
            askDelete={askDelete}
            canDelete={!goal.openingReserved && !goalsWithHistory.has(goal.id)}
          />
        ))}
      </div>
      {!state.goals.length && (
        <section className="panel">
          <Empty
            title="Qual é seu próximo plano?"
            text="Dê um nome à sua meta e acompanhe o que já guardou."
            action={
              <button
                className="primary-button"
                onClick={() => openEditor("goals")}
              >
                Criar minha primeira meta
              </button>
            }
          />
        </section>
      )}
    </>
  );
}
