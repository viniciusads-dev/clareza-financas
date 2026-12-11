"use client";

import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Goal, State } from "@/shared/finance";

export default function TransferDestination({ state, sourceId, accountId, goalId, onSelect, onManageGoal }: {
  state: State;
  sourceId: string;
  accountId: string;
  goalId: string;
  onSelect: (accountId: string, goalId: string) => void;
  onManageGoal: (goal?: Goal) => void;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(goalId ? "goals" : "accounts");
  const selectedAccount = state.accounts.find((account) => account.id === accountId);
  const selectedGoal = state.goals.find((goal) => goal.id === goalId);
  const accounts = state.accounts.filter((account) => account.id !== sourceId);
  const groups = state.accounts
    .filter((account) => account.kind !== "credit")
    .map((account) => ({ account, goals: state.goals.filter((goal) => goal.accountId === account.id) }))
    .filter(({ goals }) => goals.length);
  const manualGoals = state.goals.filter((goal) => !goal.accountId);
  const selectedLabel = selectedGoal && selectedAccount
    ? `${selectedAccount.name} · ${selectedGoal.name}`
    : selectedAccount?.name ?? "Selecione o destino";

  function select(nextAccountId: string, nextGoalId = "") {
    onSelect(nextAccountId, nextGoalId);
    setOpen(false);
  }

  return (
    <div className="field">
      <span>Destino</span>
      <Popover open={open} onOpenChange={(next) => {
        if (next) setTab(goalId ? "goals" : "accounts");
        setOpen(next);
      }}>
        <PopoverTrigger type="button" className="destination-trigger" aria-label={`Destino: ${selectedLabel}`}>
          <span>{selectedLabel}</span>
          <ChevronDown size={16} aria-hidden />
        </PopoverTrigger>
        <PopoverContent aria-label="Escolher destino" align="start" className="destination-menu">
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList aria-label="Tipo de destino" className="w-full">
              <TabsTrigger type="button" value="accounts">Contas</TabsTrigger>
              <TabsTrigger type="button" value="goals">Metas</TabsTrigger>
            </TabsList>
            <TabsContent value="accounts" className="destination-options">
              {accounts.map((account) => (
                <button key={account.id} type="button" aria-pressed={!goalId && accountId === account.id} onClick={() => select(account.id)}>
                  <span>{account.name}</span>
                  {!goalId && accountId === account.id && <Check size={16} aria-hidden />}
                </button>
              ))}
              {!accounts.length && <p>Cadastre outra conta para transferir entre contas.</p>}
            </TabsContent>
            <TabsContent value="goals" className="destination-options">
              {groups.map(({ account, goals }) => (
                <div key={account.id} role="group" aria-label={account.name}>
                  <p>{account.name}</p>
                  {goals.map((goal) => (
                    <button key={goal.id} type="button" aria-label={`${account.name} · ${goal.name}`} aria-pressed={goalId === goal.id} onClick={() => select(account.id, goal.id)}>
                      <span>{goal.name}</span>
                      {goalId === goal.id && <Check size={16} aria-hidden />}
                    </button>
                  ))}
                </div>
              ))}
              {!groups.length && (
                <>
                  <p>Vincule uma meta a uma conta para guardar dinheiro nela.</p>
                  {manualGoals.map((goal) => (
                    <button key={goal.id} type="button" onClick={() => { setOpen(false); onManageGoal(goal); }}>
                      Vincular {goal.name}
                    </button>
                  ))}
                  {!manualGoals.length && (
                    <button type="button" onClick={() => { setOpen(false); onManageGoal(); }}>Criar meta</button>
                  )}
                </>
              )}
            </TabsContent>
          </Tabs>
        </PopoverContent>
      </Popover>
    </div>
  );
}
