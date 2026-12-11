# Clareza — finanças pessoais

Aplicação web em português, orientada a registros rápidos e à construção gradual de um hábito financeiro. Acesso privado, dados persistentes e separação de frontend e backend por uma API JSON.

## Começar

Ao acessar sem registros, a aplicação mostra uma **prévia identificada com dados fictícios**. Clique em **Começar minhas finanças**, cadastre uma conta com o saldo atual e registre o próximo gasto. Os exemplos nunca são gravados no banco.

O registro rápido aceita `Café 12,50` e abre uma conferência com descrição e valor preenchidos. O modo foco reduz o painel a saldo, receitas, despesas, registros e compromissos. Visibilidade dos valores e modo foco são as únicas preferências armazenadas no navegador; registros financeiros ficam no backend.

## Arquitetura

| Diretório | Responsabilidade |
| --- | --- |
| `frontend/` | Aplicação React, formulários acessíveis e cliente HTTP. Não importa banco ou código do backend. |
| `backend/src/index.ts` | API TypeScript independente do React/Vinext, com `fetch(Request, Env)`. Autorização, validação Zod e acesso D1. |
| `shared/finance.ts` | Contratos e funções financeiras puras, sem acesso a dados. |
| `db/schema.ts`, `drizzle/` | Esquema Drizzle e migrações SQL versionadas. |
| `app/` | Entrada e metadados do frontend. |
| `worker/index.ts` | Adaptador da hospedagem: encaminha `/api/*` ao backend e o restante ao frontend. |

**Nesta entrega, frontend e backend são módulos separados que se comunicam por HTTP, publicados no mesmo Worker e domínio. Não são dois serviços implantados independentemente.** O backend não depende do framework de apresentação e mantém a sessão e a autorização no servidor. A separação de pastas, por si só, não assegura o sistema.

## Funcionalidades

- Cadastro, edição e exclusão de contas, cartões, lançamentos, orçamentos e metas.
- Receitas/despesas pagas e previstas, busca, filtros por mês e exportação CSV.
- Transferências entre contas ou para metas vinculadas e registro de pagamento de fatura como transferência.
- Compras no cartão com até 48 parcelas, fechamento, vencimento e divisão exata dos centavos.
- Orçamentos por categoria/mês, gráficos de despesas e fluxo acumulado mensal.
- Metas manuais ou vinculadas a uma conta, com valor desejado, prazo e sugestão mensal de economia. Metas vinculadas têm aportes e resgates no extrato.
- Onboarding em três passos para criar a primeira conta, informar renda e iniciar uma meta.
- Lançamentos recorrentes semanais, mensais ou anuais, gerados no momento certo sem serviço externo.
- Agenda financeira com compromissos vencidos e próximos, alertas internos e insights determinísticos.
- Categorias personalizadas, subcategorias e tags aplicáveis a lançamentos e recorrências.
- Modo foco, ocultação de valores e interface responsiva.

## Regras financeiras

Os valores transitam na API como **centavos inteiros**. Uma compra de R$ 100,00 em três parcelas gera R$ 33,34 + R$ 33,33 + R$ 33,33. Datas que caem fora do mês são ajustadas ao último dia. Compras no dia do fechamento já entram no próximo ciclo.

- O saldo de contas considera o saldo inicial e lançamentos concluídos até hoje, no calendário de São Paulo.
- Despesas no cartão compõem a dívida total, incluindo parcelas futuras. Não debitam a conta bancária antes do pagamento.
- Disponível após compromissos = saldo de contas − dívida total dos cartões − todas as despesas pendentes fora dos cartões. É uma projeção conservadora baseada nos registros, sem incluir receitas futuras ou descontar metas.
- Receitas/despesas mensais incluem lançamentos previstos. Parcelas do cartão entram no mês de vencimento. Transferências ficam fora do total de receitas e despesas.
- Um pagamento de cartão é uma transferência associada explicitamente ao mês da fatura, mesmo quando pago em outro mês.
- Saldo inicial negativo de cartão aparece na dívida total; não cria automaticamente lançamentos de uma fatura histórica.
- O saldo de uma conta inclui o valor guardado. O disponível é o total menos o saldo das metas vinculadas, e é a base da projeção de caixa. Aportes e resgates são transferências internas. Um aporte pode aproveitar uma transferência que já está no extrato.
- Excluir uma parcela exclui apenas aquela parcela. Parcelas existentes não são editadas em lote.

## Segurança implementada

- Cadastro e login próprios do Clareza, com senha derivada por PBKDF2 e sessões em cookie HttpOnly.
- Cada registro financeiro usa o ID da conta autenticada no servidor; o navegador nunca envia um proprietário escolhido pelo usuário.
- Não confie em identificadores enviados pelo navegador: o proprietário dos dados é obtido da sessão HttpOnly validada no servidor.
- Leituras e mutações sempre usam o proprietário autenticado, inclusive verificações de referências entre contas e lançamentos.
- API rejeita acessos sem identidade, escrita de outra origem, tipos inválidos, centavos fracionários, datas impossíveis e payloads maiores que 16 KB.
- SQL parametrizado, operações de múltiplas parcelas em lote transacional, chaves de idempotência por operação e respostas privadas com `Cache-Control: no-store`.
- Limitação de 90 operações concluídas por usuário/minuto. É um controle básico, não uma proteção dedicada contra DDoS.
- CSV neutraliza prefixos de fórmulas em campos exportados; conteúdo textual no app é renderizado pelo React.
- Sem credenciais bancárias ou segredos no frontend.

Os testes automatizados cobrem cálculos, recorrências, taxonomia e regras de API, não constituem uma auditoria de segurança completa. Contas/cartões continuam sendo cadastros manuais: não há Open Finance, conciliação bancária automática, notificações externas ou cálculo de juros/rendimentos nesta versão. Alertas e insights são exibidos dentro do app, sem dependência de IA ou provedor pago.

## Desenvolvimento e verificação

Requer Node.js 24 para os testes com SQLite nativo. O runtime da aplicação usa React, TypeScript, Vinext/Vite e Cloudflare D1. As versões estão fixadas no lockfile.

```bash
npm run install:ci
npm run dev
npm test
npx tsc --noEmit
npm run build
```

O acesso aos dados requer uma sessão criada pelo cadastro ou login. Em desenvolvimento, o banco D1 local precisa receber as migrações antes do primeiro cadastro. As migrações D1 são aplicadas pela hospedagem antes da publicação.

## Referências de produto

- [Mobills: organização, planejamento e cartões](https://www.mobills.com.br/blog/mobills/como-utilizar-o-mobills/)
- [Organizze: gestão simples de finanças pessoais](https://www.organizze.com.br/)
- [Minhas Economias](https://minhaseconomias.com.br/)

A identidade visual e o código são próprios. As referências servem de inspiração funcional, sem replicar marcas ou telas.
