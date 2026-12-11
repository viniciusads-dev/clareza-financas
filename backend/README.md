API TypeScript em `src/index.ts`, com contrato Fetch e binding D1. Independente do React/Vinext. A implantação inicial compartilha o adaptador Worker com o frontend; veja o README principal para o limite de confiança da identidade e as regras de segurança.

## Metas vinculadas e transferências

- `POST /api/goals` e `PUT /api/goals/:id` aceitam `accountId` para vincular uma conta sem cartão. Ao vincular com `saved` maior que zero, envie `initialFunding: "account"` se o valor já estiver no saldo da conta, ou `"separate"` se for um saldo inicial separado. O valor guardado de metas vinculadas é calculado a partir desse saldo inicial e dos lançamentos.
- `POST /api/transactions` e `PUT /api/transactions/:id` aceitam `toGoalId` para guardar e `fromGoalId` para resgatar. Envie `type: "transfer"`, `status: "paid"`, o valor em centavos e as contas em `accountId` e `toId`. O destino de um aporte deve ser a conta da meta. No resgate, ambas as contas devem ser a conta da meta. As movimentações em metas registram operações realizadas até o dia atual.
- Para aproveitar uma transferência registrada, atualize-a com `toGoalId` de uma meta da conta de destino, preservando as contas, o valor e a data da transferência. A resposta continua referenciando a mesma operação no extrato.
- A sessão, a origem e o cabeçalho `Idempotency-Key` seguem o contrato existente. Campo inválido retorna `400`. Saldo insuficiente, vínculo que protege histórico ou mudança concorrente retorna `409`.
