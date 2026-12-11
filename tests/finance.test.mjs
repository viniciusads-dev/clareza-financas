import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {handleApi,readState,money,brl,addMonths,cardDue,cardInvoiceForPurchaseDate,cardInvoicesFor,splitAmount,balances,accountBalances,monthStats,invoiceBalance,creditCardInvoiceSummary,today,isBusinessDay,scheduledIncomeDate} from '../.sites-runtime/finance-test.mjs';
const account={name:'Conta',kind:'checking',opening:100000,color:'#267a55',limit:0,closing:5,due:12};
const fixtureTokens={alice:'fixture-session-alice',bob:'fixture-session-bob'};
function fixtureCookie(owner){return owner?`clareza_session=${fixtureTokens[owner]}`:''}
function req(path,method='GET',data,owner='alice',key=crypto.randomUUID(),origin='https://finance.test'){return new Request('https://finance.test/api/'+path,{method,headers:{...(owner?{Cookie:fixtureCookie(owner)}:{}),'Content-Type':'application/json','Origin':origin,'Idempotency-Key':key},body:method==='GET'||method==='DELETE'?undefined:JSON.stringify(data)})}
function authReq(path,method='POST',data,cookie=''){return new Request('https://finance.test/api/'+path,{method,headers:{'Content-Type':'application/json','Origin':'https://finance.test',...(cookie?{Cookie:cookie}:{})},body:method==='GET'?undefined:JSON.stringify(data)})}
function seedFixtureUsers(sqlite){const now=Date.now();for(const [owner,token] of Object.entries(fixtureTokens)){sqlite.prepare('INSERT INTO app_users (id,email,name,password_hash,password_salt,password_iterations,created) VALUES (?,?,?,?,?,?,?)').run(owner,`${owner}@fixture.test`,owner,'fixture-hash','fixture-salt',1,now);sqlite.prepare('INSERT INTO app_sessions (id,user_id,token_hash,created,expires) VALUES (?,?,?,?,?)').run(`session-${owner}`,owner,createHash('sha256').update(token).digest('hex'),now,now+86400000)}}
function database() {
  const sqlite = new DatabaseSync(':memory:');
  for (const migration of ['0000_overjoyed_lenny_balinger', '0001_add_app_auth', '0002_store_idempotency_results']) {
    sqlite.exec(readFileSync(new URL(`../drizzle/${migration}.sql`, import.meta.url), 'utf8'));
  }
  seedFixtureUsers(sqlite);
  const db = {
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...values) { params = values; return statement; },
        async first() { return sqlite.prepare(sql).get(...params) || null; },
        async all() { return { results: sqlite.prepare(sql).all(...params) }; },
        run() { return sqlite.prepare(sql).run(...params); },
      };
      return statement;
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map((statement) => statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { db, sqlite };
}
async function seed(db, owner = 'alice', data = account) {
  const response = await handleApi(req('accounts', 'POST', data, owner), { DB: db });
  assert.equal(response.status, 201);
  const { id } = await response.json();
  return (await readState(db, owner)).accounts.find((entry) => entry.id === id);
}

const goalDraft = { name: 'Reserva', target: 500000, saved: 0, date: '2028-12-31', color: '#267a55' };
async function createGoal(db, draft, owner = 'alice') {
  const response = await handleApi(req('goals', 'POST', { ...goalDraft, ...draft }, owner), { DB: db });
  assert.equal(response.status, 201, await response.clone().text());
  return (await response.json()).id;
}

function transfer(accountId, toId, amount, goal = {}) {
  return { title: 'Transferência', type: 'transfer', category: 'Transferência', amount, accountId, toId, status: 'paid', date: today(), ...goal };
}

test('Same-bank and cross-bank goal deposits preserve total cash and stay outside income and expenses', async () => {
  const { db } = database();
  const nubank = await seed(db, 'alice', { ...account, name: 'Nubank', opening: 300000 });
  const picpay = await seed(db, 'alice', { ...account, name: 'PicPay', opening: 0 });
  const reserve = await createGoal(db, { accountId: nubank.id });
  const gamer = await createGoal(db, { name: 'PC Gamer', accountId: picpay.id });
  const first = await handleApi(req('transactions', 'POST', transfer(nubank.id, nubank.id, 100000, { toGoalId: reserve })), { DB: db });
  assert.equal(first.status, 201, await first.clone().text());
  const key = crypto.randomUUID();
  const second = () => handleApi(req('transactions', 'POST', transfer(nubank.id, picpay.id, 200000, { toGoalId: gamer }), 'alice', key), { DB: db });
  const result = await second();
  assert.equal(result.status, 201);
  assert.deepEqual(await (await second()).json(), await result.json());
  const state = await readState(db, 'alice');
  assert.equal(state.transactions.length, 2);
  assert.deepEqual(accountBalances(state), {
    total: { [nubank.id]: 100000, [picpay.id]: 200000 },
    reserved: { [nubank.id]: 100000, [picpay.id]: 200000 },
    available: { [nubank.id]: 0, [picpay.id]: 0 },
    saved: { [reserve]: 100000, [gamer]: 200000 },
  });
  const { income, expense } = monthStats(state, today().slice(0, 7));
  assert.deepEqual([income, expense], [0, 0]);
  const rejected = await handleApi(req('transactions', 'POST', transfer(nubank.id, picpay.id, 1, { toGoalId: gamer })), { DB: db });
  assert.equal(rejected.status, 409);
});

test('Linking an existing transfer reuses its ID and protects withdrawals and references', async () => {
  const { db } = database();
  const bank = await seed(db);
  const destination = await seed(db, 'alice', { ...account, opening: 0 });
  const other = await seed(db, 'bob');
  const reserve = await createGoal(db, { accountId: destination.id });
  const foreignGoal = await createGoal(db, { accountId: other.id }, 'bob');
  const original = transfer(bank.id, destination.id, 29000);
  const created = await handleApi(req('transactions', 'POST', original), { DB: db });
  const { id } = await created.json();
  const invalid = await handleApi(req('transactions/' + id, 'PUT', { ...original, toGoalId: foreignGoal }), { DB: db });
  assert.equal(invalid.status, 400);
  const linked = await handleApi(req('transactions/' + id, 'PUT', { ...original, toGoalId: reserve }), { DB: db });
  assert.equal(linked.status, 200);
  const state = await readState(db, 'alice');
  assert.deepEqual(state.transactions.map((entry) => entry.id), [id]);
  assert.equal(accountBalances(state).available[bank.id], 71000);
  assert.equal(accountBalances(state).reserved[destination.id], 29000);
  const resgate = transfer(destination.id, destination.id, 10000, { fromGoalId: reserve });
  const withdraw = await handleApi(req('transactions', 'POST', resgate), { DB: db });
  assert.equal(withdraw.status, 201, await withdraw.clone().text());
  assert.equal(accountBalances(await readState(db, 'alice')).available[destination.id], 10000);
  for (const [path, method, payload] of [
    ['transactions', 'POST', { ...resgate, amount: 19001 }],
    ['transactions/' + id, 'DELETE'],
    ['transactions/' + id, 'PUT', original],
    ['goals/' + reserve, 'DELETE'],
    ['accounts/' + destination.id, 'DELETE'],
  ]) {
    const response = await handleApi(req(path, method, payload), { DB: db });
    assert.equal(response.status, 409, await response.clone().text());
  }
});

test('Linking manual progress distinguishes existing cash from a separate opening reserve', async () => {
  const { db } = database();
  const bank = await seed(db);
  const manual = await createGoal(db, { saved: 10000 });
  assert.equal(accountBalances(await readState(db, 'alice')).available[bank.id], 100000);
  const payload = { ...goalDraft, accountId: bank.id, saved: 10000 };
  const noFunding = await handleApi(req('goals/' + manual, 'PUT', payload), { DB: db });
  assert.equal(noFunding.status, 400);
  const linked = await handleApi(req('goals/' + manual, 'PUT', { ...payload, initialFunding: 'account' }), { DB: db });
  assert.equal(linked.status, 200, await linked.clone().text());
  const apart = await createGoal(db, { accountId: bank.id, initialFunding: 'separate', saved: 15000 });
  const state = await readState(db, 'alice');
  const funds = accountBalances(state);
  assert.deepEqual([funds.total[bank.id], funds.reserved[bank.id], funds.available[bank.id]], [115000, 25000, 90000]);
  assert.deepEqual(funds.saved, { [manual]: 10000, [apart]: 15000 });
  assert.equal(state.transactions.length, 1);
});

test('Concurrent deposits cannot overdraw the same source and duplicate retries replay one result', async () => {
  const { db } = database();
  const bank = await seed(db);
  const reserve = await createGoal(db, { accountId: bank.id });
  const originalBatch = db.batch;
  function sendConcurrent(payload, firstKey, secondKey) {
    let arrived = 0;
    let release;
    const barrier = new Promise((resolve) => { release = resolve; });
    db.batch = async (statements) => {
      if (++arrived === 2) release();
      await barrier;
      return originalBatch(statements);
    };
    return Promise.all([firstKey, secondKey].map(
      (key) => handleApi(req('transactions', 'POST', payload, 'alice', key), { DB: db }),
    ));
  }
  const { id: accountId } = bank;
  const competing = await sendConcurrent(transfer(accountId, accountId, 60000, { toGoalId: reserve }), crypto.randomUUID(), crypto.randomUUID());
  assert.deepEqual(competing.map(({ status }) => status).sort(), [201, 409]);
  const key = crypto.randomUUID();
  const [first, second] = await sendConcurrent(transfer(accountId, accountId, 25000, { toGoalId: reserve }), key, key);
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.deepEqual(await first.json(), await second.json());
  const state = await readState(db, 'alice');
  assert.equal(state.transactions.length, 2);
  assert.equal(accountBalances(state).available[accountId], 15000);
});
test('BRL parser preserves cents and rejects excess precision',()=>{assert.equal(money('1.234,56'),123456);assert.equal(money('0,01'),1);assert.equal(money('-45,10'),-4510);assert.throws(()=>money('12,999'));assert.throws(()=>money('Infinity'));assert.throws(()=>money('1e6'))});
test('BRL formatter receives cent values without scaling them twice',()=>{assert.match(brl(57298),/572,98/);assert.match(brl(2491),/24,91/)});
test('Installments preserve every cent and include the card closing date',()=>{assert.deepEqual(splitAmount(10000,3),[3334,3333,3333]);assert.equal(addMonths('2026-01-31',1),'2026-02-28');assert.equal(addMonths('2024-01-31',1),'2024-02-29');assert.equal(cardDue('2026-09-05',5,12),'2026-09-12');assert.equal(cardDue('2026-09-04',5,12),'2026-09-12');assert.equal(cardDue('2026-12-26',25,5),'2027-02-05')});
test('Card cut-off periods are inclusive and use the complete invoice cycle',()=>{
  const card={id:'card',name:'Cartão',kind:'credit',opening:0,color:'#d08b45',limit:500000,closing:24,due:10};
  const before=cardInvoiceForPurchaseDate(card,'2026-08-25');
  const cutoff=cardInvoiceForPurchaseDate(card,'2026-09-24');
  const after=cardInvoiceForPurchaseDate(card,'2026-09-25');
  assert.deepEqual([before.id,before.periodStart,before.periodEnd,before.dueDate],['card:2026-09-24','2026-08-25','2026-09-24','2026-10-10']);
  assert.equal(cutoff.id,before.id);
  assert.deepEqual([after.periodStart,after.periodEnd,after.dueDate],['2026-09-25','2026-10-24','2026-11-10']);
});
test('Card invoices keep installment cycles and separate settled from scheduled payments',()=>{
  const card={id:'card',name:'Cartão',kind:'credit',opening:0,color:'#d08b45',limit:500000,closing:24,due:10};
  const bank={...account,id:'bank'};
  const first=cardInvoiceForPurchaseDate(card,'2026-09-24');
  const next=cardInvoiceForPurchaseDate(card,'2026-09-25');
  const expense=(id,amount,period,date)=>({id,title:'Compra',amount,type:'expense',category:'Compras',accountId:'card',date,purchaseDate:'2026-09-24',status:'pending',cardInvoiceId:period.id,cardInvoicePeriodStart:period.periodStart,cardInvoicePeriodEnd:period.periodEnd,cardInvoiceDueDate:period.dueDate});
  const payment=(id,amount,period,date)=>({id,title:'Pagamento',amount,type:'transfer',category:'Transferência',accountId:'bank',toId:'card',invoiceMonth:period.dueMonth,date,status:'paid',cardInvoiceId:period.id,cardInvoicePeriodStart:period.periodStart,cardInvoicePeriodEnd:period.periodEnd,cardInvoiceDueDate:period.dueDate});
  const state={accounts:[card,bank],transactions:[expense('first',10000,first,first.dueDate),expense('next',4000,next,next.dueDate),payment('settled',2500,first,'2026-09-20'),payment('scheduled',5000,first,'2026-10-09')],budgets:[],goals:[],recurrences:[],incomePlans:[],categories:[],tags:[]};
  const invoices=cardInvoicesFor(state,card,'2026-09-23');
  const current=invoices.find(invoice=>invoice.id===first.id);
  const following=invoices.find(invoice=>invoice.id===next.id);
  assert.equal(current.spent,10000);
  assert.equal(current.paid,2500);
  assert.equal(current.outstanding,7500);
  assert.equal(current.scheduledPayment,5000);
  assert.equal(current.projectedOutstanding,2500);
  assert.equal(following.previousSpent,10000);
});
test('Missing identity is denied before any data access',async()=>{assert.equal((await handleApi(req('state','GET',undefined,''),{})).status,401)});
test('Account registration and login work with Cloudflare-compatible password hashing',async()=>{const {db,sqlite}=database();const credentials={name:'Maria Clareza',email:'Maria@Example.com',password:'senha-segura-123',privacyAccepted:true};const registered=await handleApi(authReq('auth/register','POST',credentials),{DB:db});assert.equal(registered.status,201);const stored=sqlite.prepare('SELECT email, password_iterations FROM app_users WHERE email = ?').get('maria@example.com');assert.equal(stored.email,'maria@example.com');assert.equal(stored.password_iterations,100000);const cookie=registered.headers.get('set-cookie');assert.match(cookie,/clareza_session=.*HttpOnly/);const session=await handleApi(authReq('auth/session','GET',undefined,cookie),{DB:db});assert.equal(session.status,200);assert.equal((await session.json()).authenticated,true);assert.equal((await handleApi(authReq('auth/login','POST',{email:'maria@example.com',password:'senha-segura-123'}),{DB:db})).status,200);assert.equal((await handleApi(authReq('auth/login','POST',{email:'maria@example.com',password:'errada'}),{DB:db})).status,401)});
test('Foreign origins are rejected',async()=>{const {db}=database();assert.equal((await handleApi(req('accounts','POST',account,'alice',crypto.randomUUID(),'https://evil.test'),{DB:db})).status,403)});
test('Owner scoped reads, updates, deletes and references',async()=>{const {db}=database();const a=await seed(db);assert.equal((await readState(db,'bob')).accounts.length,0);assert.equal((await handleApi(req('accounts/'+a.id,'PUT',{...account,name:'hacked'},'bob'),{DB:db})).status,404);assert.equal((await handleApi(req('accounts/'+a.id,'DELETE',undefined,'bob'),{DB:db})).status,404);assert.equal((await handleApi(req('transactions','POST',{title:'x',amount:100,type:'expense',category:'Outros',accountId:a.id,date:'2026-09-08',status:'paid'},'bob'),{DB:db})).status,400)});
test('Non-transfer records cannot reference a destination account',async()=>{const {db}=database();const source=await seed(db);const destination=await seed(db,'alice',{...account,name:'Destino'});const response=await handleApi(req('transactions','POST',{title:'Despesa',amount:100,type:'expense',category:'Outros',accountId:source.id,toId:destination.id,date:'2026-09-08',status:'paid'},'alice'),{DB:db});assert.equal(response.status,400);assert.equal((await readState(db,'alice')).transactions.length,0)});
test('Editing and deleting preserve the persisted centavo value',async()=>{const {db}=database();const a=await seed(db);const created=await handleApi(req('transactions','POST',{title:'Café',amount:12345,type:'expense',category:'Outros',accountId:a.id,date:'2026-09-08',status:'paid'},'alice'),{DB:db});assert.equal(created.status,201);const id=(await created.json()).id;const edited=await handleApi(req('transactions/'+id,'PUT',{title:'Café grande',amount:12346,type:'expense',category:'Outros',accountId:a.id,date:'2026-09-08',status:'paid',installments:1},'alice'),{DB:db});assert.equal(edited.status,200);assert.equal((await readState(db,'alice')).transactions[0].amount,12346);assert.equal((await handleApi(req('transactions/'+id,'DELETE',undefined,'alice'),{DB:db})).status,200);assert.equal((await readState(db,'alice')).transactions.length,0)});
test('Idempotency keys replay the original response and reject reuse',async()=>{const {db}=database();const key=crypto.randomUUID();const first=await handleApi(req('accounts','POST',account,'alice',key),{DB:db});assert.equal(first.status,201);const firstBody=await first.json();const replay=await handleApi(req('accounts','POST',account,'alice',key),{DB:db});assert.equal(replay.status,201);assert.deepEqual(await replay.json(),firstBody);assert.equal((await handleApi(req('accounts','POST',{...account,name:'Outra'},'alice',key),{DB:db})).status,409);assert.equal((await readState(db,'alice')).accounts.length,1)});
test('Onboarding validates before writing and is atomic and replayable',async()=>{const {db}=database();const key=crypto.randomUUID();const invalid={account:{...account},goal:{name:'Reserva',target:0,saved:0,date:'2027-01-01',color:'#5376d9'}};assert.equal((await handleApi(req('onboarding','POST',invalid,'alice',key),{DB:db})).status,400);assert.equal((await readState(db,'alice')).accounts.length,0);const payload={account:{...account,name:'Conta inicial',opening:57298},income:{title:'Renda mensal',amount:250000,startMonth:'2026-09',active:false,automatic:false,businessDayRule:'previous_business_day'},goal:{name:'Reserva',target:1000000,saved:0,date:'2027-01-01',color:'#5376d9'}};const first=await handleApi(req('onboarding','POST',payload,'alice',key),{DB:db});assert.equal(first.status,201);const response=await first.json();const replay=await handleApi(req('onboarding','POST',payload,'alice',key),{DB:db});assert.equal(replay.status,201);assert.deepEqual(await replay.json(),response);const state=await readState(db,'alice');assert.equal(state.accounts.length,1);assert.equal(state.incomePlans.length,1);assert.equal(state.goals.length,1);assert.equal(state.accounts[0].opening,57298);assert.equal(state.incomePlans[0].amount,250000);assert.equal((await handleApi(req('onboarding','POST',{...payload,account:{...payload.account,name:'Outra'}},'alice',key),{DB:db})).status,409)});
test('Credit installments are atomic, payments are not new expenses',async()=>{const {db}=database();const cash=await seed(db);const card=await seed(db,'alice',{...account,name:'Cartão',kind:'credit',opening:0});const buy={title:'Compra',amount:10000,type:'expense',category:'Compras',accountId:card.id,date:'2026-09-04',status:'pending',installments:3};assert.equal((await handleApi(req('transactions','POST',buy),{DB:db})).status,201);let s=await readState(db,'alice');assert.equal(s.transactions.length,3);assert.equal(s.transactions.reduce((n,t)=>n+t.amount,0),10000);assert.deepEqual(s.transactions.map(t=>t.date).sort(),['2026-09-12','2026-10-12','2026-11-12']);assert.ok(s.transactions.every(t=>t.purchaseDate==='2026-09-04'&&t.cardInvoiceId));const payment={title:'Fatura',amount:3334,type:'transfer',category:'Transferência',accountId:cash.id,toId:card.id,date:'2026-10-01',invoiceMonth:'2026-09',status:'paid'};assert.equal((await handleApi(req('transactions','POST',payment),{DB:db})).status,201);s=await readState(db,'alice');assert.equal(invoiceBalance(s,card.id,'2026-09','2026-10-01'),0);assert.equal(invoiceBalance(s,card.id,'2026-10','2026-10-01'),3333);const b=balances(s,'2026-10-01');assert.equal(b[cash.id],96666);assert.equal(b[card.id],-6666);assert.equal(s.transactions.filter(t=>t.type==='expense').reduce((n,t)=>n+t.amount,0),10000)});
test('Editing a grouped card installment changes only that occurrence',async()=>{
  const {db}=database();
  const card=await seed(db,'alice',{...account,name:'Cartão',kind:'credit',opening:0});
  const buy={title:'Notebook',amount:30000,type:'expense',category:'Compras',accountId:card.id,date:'2026-09-04',status:'pending',installments:3};
  assert.equal((await handleApi(req('transactions','POST',buy),{DB:db})).status,201);
  let state=await readState(db,'alice');
  const target=state.transactions.find(transaction=>transaction.installment===2);
  const edited=await handleApi(req('transactions/'+target.id,'PUT',{title:'Notebook parcela ajustada',amount:11000,type:'expense',category:'Compras',accountId:card.id,date:target.date,status:'pending',installments:1}),{DB:db});
  assert.equal(edited.status,200);
  state=await readState(db,'alice');
  const group=state.transactions.filter(transaction=>transaction.groupId===target.groupId).sort((a,b)=>a.installment-b.installment);
  assert.equal(group.length,3);
  assert.deepEqual(group.map(transaction=>transaction.amount),[10000,11000,10000]);
  assert.deepEqual(group.map(transaction=>transaction.installment),[1,2,3]);
  assert.ok(group.every(transaction=>transaction.installments===3&&transaction.purchaseDate==='2026-09-04'));
  assert.equal(group[0].title,'Notebook');
  assert.equal(group[1].title,'Notebook parcela ajustada');
  assert.equal(group[2].title,'Notebook');
});
test('Card invoice summary keeps spending visible after payment and separates future commitments',()=>{
  const state={accounts:[],transactions:[
    {id:'aug-a',title:'Mercado',amount:12000,type:'expense',category:'Alimenta\u00e7\u00e3o',accountId:'card',date:'2026-08-12',status:'pending'},
    {id:'aug-pay',title:'Pagamento agosto',amount:12000,type:'transfer',category:'Transfer\u00eancia',accountId:'bank',toId:'card',invoiceMonth:'2026-08',date:'2026-09-01',status:'paid'},
    {id:'sep-a',title:'Mercado',amount:10000,type:'expense',category:'Alimenta\u00e7\u00e3o',accountId:'card',date:'2026-09-12',status:'pending'},
    {id:'sep-h',title:'Farm\u00e1cia',amount:5000,type:'expense',category:'Sa\u00fade',accountId:'card',date:'2026-09-12',status:'pending'},
    {id:'sep-pay',title:'Pagamento setembro',amount:15000,type:'transfer',category:'Transfer\u00eancia',accountId:'bank',toId:'card',invoiceMonth:'2026-09',date:'2026-09-20',status:'paid'},
    {id:'oct-a',title:'Parcela',amount:4000,type:'expense',category:'Compras',accountId:'card',date:'2026-10-12',status:'pending'},
    {id:'oct-pay',title:'Pagamento adiantado',amount:1000,type:'transfer',category:'Transfer\u00eancia',accountId:'bank',toId:'card',invoiceMonth:'2026-10',date:'2026-10-01',status:'paid'},
    {id:'nov-a',title:'Parcela',amount:2500,type:'expense',category:'Compras',accountId:'card',date:'2026-11-12',status:'pending'},
  ],budgets:[],goals:[],recurrences:[],incomePlans:[],categories:[],tags:[]};
  const summary=creditCardInvoiceSummary(state,'card','2026-09');
  assert.equal(summary.spent,15000);
  assert.equal(summary.paid,15000);
  assert.equal(summary.outstanding,0);
  assert.equal(invoiceBalance(state,'card','2026-09'),0);
  assert.equal(summary.previousSpent,12000);
  assert.equal(summary.change,3000);
  assert.equal(summary.futureCommitted,5500);
  assert.deepEqual(summary.upcomingInvoices.map(invoice=>invoice.month),['2026-10','2026-11']);
  assert.deepEqual(summary.topCategory,{name:'Alimenta\u00e7\u00e3o',amount:10000});
});
test('Card invoice summary compares across year boundaries',()=>{
  const state={accounts:[],transactions:[
    {id:'dec-a',title:'Compra',amount:700,type:'expense',category:'Outros',accountId:'card',date:'2025-12-12',status:'pending'},
    {id:'jan-a',title:'Compra',amount:900,type:'expense',category:'Outros',accountId:'card',date:'2026-01-12',status:'pending'},
  ],budgets:[],goals:[],recurrences:[],incomePlans:[],categories:[],tags:[]};
  assert.equal(creditCardInvoiceSummary(state,'card','2026-01').previousSpent,700);
});
test('Personal card target is optional, persisted, and validated',async()=>{
  const {db}=database();
  const card=await seed(db,'alice',{...account,name:'Cart\u00e3o meta',kind:'credit',monthlyTarget:180000});
  assert.equal(card.monthlyTarget,180000);
  assert.equal((await handleApi(req('accounts','POST',{...account,name:'Meta inv\u00e1lida',kind:'credit',monthlyTarget:-1}),{DB:db})).status,400);
  assert.equal((await handleApi(req('accounts','POST',{...account,name:'Cart\u00e3o sem meta',kind:'credit'}),{DB:db})).status,201);
});
test('Pending cash expenses do not debit the bank, delete preserves references',async()=>{const {db}=database();const a=await seed(db);const t={title:'Aluguel',amount:12000,type:'expense',category:'Moradia',accountId:a.id,date:'2026-09-08',status:'pending'};assert.equal((await handleApi(req('transactions','POST',t),{DB:db})).status,201);const s=await readState(db,'alice');assert.equal(balances(s,'2026-09-08')[a.id],100000);assert.equal((await handleApi(req('accounts/'+a.id,'DELETE'),{DB:db})).status,409)});
test('Invalid dates, fractional cents and unknown fields rejected',async()=>{const {db}=database();const a=await seed(db);for(const change of [{date:'2026-02-30'},{amount:1.1},{owner:'bob'},{amount:-1}]){const t={title:'Teste',amount:100,type:'expense',category:'Outros',accountId:a.id,date:'2026-09-08',status:'paid',...change};assert.equal((await handleApi(req('transactions','POST',t),{DB:db})).status,400)}assert.equal((await readState(db,'alice')).transactions.length,0)});
test('Payload size is bounded even without content-length',async()=>{const {db}=database();assert.equal((await handleApi(req('accounts','POST',{...account,name:'a'.repeat(18000)}),{DB:db})).status,413)});
test('Literal SQL-like input stays data',async()=>{const {db}=database();await seed(db,'alice',{...account,name:"'; DROP TABLE finance_records; --"});assert.equal((await readState(db,'alice')).accounts[0].name,"'; DROP TABLE finance_records; --")});
test('Custom categories and tags can be attached to transactions',async()=>{const {db}=database();const a=await seed(db);const categoryResponse=await handleApi(req('categories','POST',{name:'Pets',type:'expense',color:'#267a55'},'alice'),{DB:db});assert.equal(categoryResponse.status,201);const categoryId=(await categoryResponse.json()).id;const subcategoryResponse=await handleApi(req('categories','POST',{name:'Veterinário',type:'expense',parentId:categoryId,color:'#5376d9'},'alice'),{DB:db});assert.equal(subcategoryResponse.status,201);const tagResponse=await handleApi(req('tags','POST',{name:'Casa',color:'#e5a04d'},'alice'),{DB:db});assert.equal(tagResponse.status,201);const tagId=(await tagResponse.json()).id;const transaction={title:'Consulta',amount:25000,type:'expense',category:'Pets',subcategory:'Veterinário',tags:[tagId],accountId:a.id,date:'2026-09-08',status:'paid'};assert.equal((await handleApi(req('transactions','POST',transaction,'alice'),{DB:db})).status,201);const state=await readState(db,'alice');assert.equal(state.categories.length,2);assert.equal(state.tags.length,1);assert.deepEqual(state.transactions[0].tags,[tagId]);assert.equal(state.transactions[0].subcategory,'Veterinário')});
test('Due recurring records generate one transaction and advance safely',async()=>{const {db}=database();const a=await seed(db);const recurrence={title:'Aluguel',amount:120000,type:'expense',category:'Moradia',accountId:a.id,startDate:today(),nextDate:today(),frequency:'monthly',active:true};assert.equal((await handleApi(req('recurrences','POST',recurrence,'alice'),{DB:db})).status,201);let response=await handleApi(req('state','GET',undefined,'alice'),{DB:db});assert.equal(response.status,200);let state=await response.json();assert.equal(state.transactions.length,1);assert.equal(state.recurrences.length,1);assert.notEqual(state.recurrences[0].nextDate,today());response=await handleApi(req('state','GET',undefined,'alice'),{DB:db});state=await response.json();assert.equal(state.transactions.length,1);assert.equal(state.recurrences.length,1)});
test('Income planning does not alter the opening balance',async()=>{const {db}=database();const a=await seed(db,'alice',{...account,opening:57298});const plan={title:'Renda mensal',amount:57298,startMonth:today().slice(0,7),active:false,automatic:false,businessDayRule:'previous_business_day'};assert.equal((await handleApi(req('incomePlans','POST',plan,'alice'),{DB:db})).status,201);const state=await readState(db,'alice');assert.equal(state.incomePlans.length,1);assert.equal(state.transactions.length,0);assert.equal(balances(state)[a.id],57298)});
test('Income scheduling moves weekends and holidays to the previous business day',()=>{assert.equal(isBusinessDay('2026-09-04'),true);assert.equal(scheduledIncomeDate('2026-09',5),'2026-09-04');assert.equal(scheduledIncomeDate('2026-09',7),'2026-09-04');assert.equal(scheduledIncomeDate('2026-11',15),'2026-11-13')});
test('Automatic income generates a paid entry once and advances the plan',async()=>{const {db}=database();const a=await seed(db);const previousMonth=addMonths(`${today().slice(0,7)}-01`,-1).slice(0,7);const plan={title:'Salário',amount:250000,accountId:a.id,dayOfMonth:5,startMonth:previousMonth,nextPeriod:previousMonth,active:true,automatic:true,businessDayRule:'previous_business_day'};assert.equal((await handleApi(req('incomePlans','POST',plan,'alice'),{DB:db})).status,201);let response=await handleApi(req('state','GET',undefined,'alice'),{DB:db});assert.equal(response.status,200);let state=await response.json();const generated=state.transactions.filter(t=>t.incomePlanId);assert.ok(generated.length>=1);assert.ok(generated.every(t=>t.type==='income'&&t.status==='paid'));assert.equal(generated[0].date,scheduledIncomeDate(previousMonth,5));assert.ok(state.incomePlans[0].nextDate>today());const balanceAfterFirstRead=balances(state)[a.id];response=await handleApi(req('state','GET',undefined,'alice'),{DB:db});state=await response.json();assert.equal(state.transactions.filter(t=>t.incomePlanId).length,generated.length);assert.equal(balances(state)[a.id],balanceAfterFirstRead)});
test('Automatic income keeps the destination account referenced',async()=>{const {db}=database();const a=await seed(db);const plan={title:'Pró-labore',amount:100000,accountId:a.id,dayOfMonth:1,startMonth:'2026-01',nextPeriod:'2026-01',active:true,automatic:true,businessDayRule:'previous_business_day'};assert.equal((await handleApi(req('incomePlans','POST',plan,'alice'),{DB:db})).status,201);const created=await readState(db,'alice');assert.equal((await handleApi(req('accounts/'+a.id,'DELETE',undefined,'alice'),{DB:db})).status,409);assert.equal(created.incomePlans[0].accountId,a.id)});
test('Cookie sessions are revoked and spoofed identity headers are ignored',async()=>{const {db}=database();const registered=await handleApi(authReq('auth/register','POST',{name:'Sessão de teste',email:'session@example.test',password:'senha-segura-123',privacyAccepted:true}),{DB:db});assert.equal(registered.status,201);const cookie=registered.headers.get('set-cookie').split(';')[0];assert.equal((await handleApi(authReq('auth/session','GET',undefined,cookie),{DB:db})).status,200);assert.equal((await handleApi(authReq('auth/logout','POST',undefined,cookie),{DB:db})).status,200);const afterLogout=await handleApi(authReq('auth/session','GET',undefined,cookie),{DB:db});assert.equal((await afterLogout.json()).authenticated,false);const spoofed=new Request('https://finance.test/api/state',{headers:{Origin:'https://finance.test','oai-authenticated-user-id':'alice',Authorization:'Bearer alice'}});assert.equal((await handleApi(spoofed,{DB:db})).status,401)});
test('Generated income occurrences accept encoded IDs and keep their plan link',async()=>{
  const {db,sqlite}=database();
  const a=await seed(db);
  const planId=crypto.randomUUID();
  const transactionId=`income-plan:${planId}:2026-09`;
  const original={title:'Renda mensal',amount:191800,type:'income',category:'Sal\u00e1rio',accountId:a.id,date:'2026-09-04',status:'paid',installments:1,incomePlanId:planId,incomePeriod:'2026-09'};
  sqlite.prepare('INSERT INTO finance_records (id, owner, kind, data, created) VALUES (?, ?, ?, ?, ?)').run(transactionId,'alice','transactions',JSON.stringify(original),Date.now());
  const updated={title:'Renda mensal',amount:191800,type:'income',category:'Sal\u00e1rio',accountId:a.id,date:'2026-10-05',status:'pending',installments:1};
  const edited=await handleApi(req('transactions/'+encodeURIComponent(transactionId),'PUT',updated,'alice'),{DB:db});
  assert.equal(edited.status,200);
  let stored=(await readState(db,'alice')).transactions.find(t=>t.id===transactionId);
  assert.equal(stored.date,'2026-10-05');
  assert.equal(stored.status,'pending');
  assert.equal(stored.incomePlanId,planId);
  assert.equal(stored.incomePeriod,'2026-09');
  assert.equal((await handleApi(req('transactions/'+encodeURIComponent(transactionId),'DELETE',undefined,'alice'),{DB:db})).status,200);
  stored=(await readState(db,'alice')).transactions.find(t=>t.id===transactionId);
  assert.equal(stored,undefined);
});
test('Public authentication attempts are rate limited before password verification',async()=>{const {db}=database();const request=()=>new Request('https://finance.test/api/auth/login',{method:'POST',headers:{Origin:'https://finance.test','Content-Type':'application/json','CF-Connecting-IP':'phase2-rate-limit'},body:JSON.stringify({email:'missing@example.test',password:'wrong-password'})});for(let i=0;i<30;i++)assert.notEqual((await handleApi(request(),{DB:db})).status,429);assert.equal((await handleApi(request(),{DB:db})).status,429)});
