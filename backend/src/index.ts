import { z } from "zod";
import {
  addMonths,
  cardInvoiceForDueDate,
  cardInvoiceForDueMonth,
  cardDue,
  nextRecurrenceDate,
  scheduledIncomeDate,
  splitAmount,
  today,
  type Account,
  type Goal,
  type IncomePlan,
  type Recurrence,
  type State,
  type Transaction,
} from "../../shared/finance";
import { goalTransferConflict, isGoalTransfer } from "./goal-transfers";
export interface Env {
  DB: D1Database;
}
type AppUser = { id: string; email: string; name: string };
const SESSION_COOKIE = "clareza_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
const AUTH_RATE_WINDOW_MS = 60_000;
const AUTH_RATE_LIMIT = 30;
const authAttempts = new Map<string, { count: number; reset: number }>();
// Cloudflare Workers limits PBKDF2 to 100,000 iterations.
const PASSWORD_ITERATIONS = 100000;
const encoder = new TextEncoder();
const cents = z.number().int().min(0).max(100000000000);
const amount = cents.min(1);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = new Date(v + "T12:00:00Z");
    return !isNaN(+d) && d.toISOString().slice(0, 10) === v;
  }, "Data inválida");
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const name = z.string().trim().min(1).max(100);
const id = z.string().min(1).max(100);
const color = z.string().regex(/^#[\da-fA-F]{6}$/);
const manualGoal = z.object({ name, target: amount, saved: cents, date, color }).strict();
const schemas = {
  accounts: z
    .object({
      name,
      kind: z.enum(["checking", "cash", "credit"]),
      opening: z.number().int().min(-100000000000).max(100000000000),
      color,
      limit: cents,
      monthlyTarget: cents.optional(),
      closing: z.number().int().min(1).max(31),
      due: z.number().int().min(1).max(31),
    })
    .strict(),
  transactions: z
    .object({
      title: name,
      amount,
      type: z.enum(["expense", "income", "transfer"]),
      category: name,
      accountId: id,
      toId: id.optional(),
      toGoalId: id.optional(),
      fromGoalId: id.optional(),
      date,
      status: z.enum(["paid", "pending"]),
      subcategory: name.optional(),
      tags: z.array(id).max(8).optional(),
      invoiceMonth: z
        .string()
        .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
        .optional(),
      cardInvoiceId: z.string().min(1).max(220).optional(),
      cardInvoicePeriodStart: date.optional(),
      cardInvoicePeriodEnd: date.optional(),
      cardInvoiceDueDate: date.optional(),
      installments: z.number().int().min(1).max(48).default(1),
    })
    .strict(),
  budgets: z
    .object({
      category: name,
      amount,
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    })
    .strict(),
  goals: manualGoal.extend({
    accountId: id.optional(),
    initialFunding: z.enum(["account", "separate"]).optional(),
  }),
  recurrences: z
    .object({
      title: name,
      amount,
      type: z.enum(["expense", "income"]),
      category: name,
      subcategory: name.optional(),
      tags: z.array(id).max(8).optional(),
      accountId: id,
      startDate: date,
      nextDate: date,
      frequency: z.enum(["weekly", "monthly", "yearly"]),
      endDate: date.optional(),
      active: z.boolean(),
    })
    .strict(),
  incomePlans: z
    .object({
      title: name,
      amount,
      accountId: id.optional(),
      dayOfMonth: z.number().int().min(1).max(31).optional(),
      startMonth: month,
      nextPeriod: month.optional(),
      nextDate: date.optional(),
      active: z.boolean(),
      automatic: z.boolean(),
      businessDayRule: z.literal("previous_business_day"),
    })
    .strict(),
  categories: z
    .object({
      name,
      type: z.enum(["expense", "income"]),
      parentId: id.optional(),
      color,
    })
    .strict(),
  tags: z.object({ name, color }).strict(),
};
const onboardingSchema = z
  .object({
    account: schemas.accounts,
    income: z
      .object({
        title: name,
        amount,
        startMonth: month,
        active: z.literal(false),
        automatic: z.literal(false),
        businessDayRule: z.literal("previous_business_day"),
      })
      .strict()
      .optional(),
    goal: manualGoal.optional(),
  })
  .strict();
class HttpError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}
function json(
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      ...extraHeaders,
    },
  });
}
function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, "Caminho inválido.");
  }
}
export async function readState(db: D1Database, owner: string): Promise<State> {
  const { results } = await db
    .prepare(
      "SELECT id, kind, data FROM finance_records WHERE owner = ? ORDER BY created, id",
    )
    .bind(owner)
    .all<{ id: string; kind: keyof State; data: string }>();
  const state: State = {
    accounts: [],
    transactions: [],
    budgets: [],
    goals: [],
    recurrences: [],
    incomePlans: [],
    categories: [],
    tags: [],
  };
  for (const r of results) {
    if (r.kind in state)
      (state[r.kind] as unknown[]).push({ ...JSON.parse(r.data), id: r.id });
  }
  return state;
}
function insert(
  db: D1Database,
  owner: string,
  kind: string,
  data: object,
  recordId = crypto.randomUUID(),
) {
  return db
    .prepare(
      "INSERT INTO finance_records (id, owner, kind, data, created) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(recordId, owner, kind, JSON.stringify(data), Date.now());
}
function insertIfMissing(
  db: D1Database,
  owner: string,
  kind: string,
  data: object,
  recordId: string,
) {
  return db
    .prepare(
      "INSERT OR IGNORE INTO finance_records (id, owner, kind, data, created) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(recordId, owner, kind, JSON.stringify(data), Date.now());
}
function idempotencyStatement(
  db: D1Database,
  requestId: string,
  owner: string,
  method: string,
  path: string,
  payloadHash: string,
  status: number,
  response: object,
  revision?: number,
) {
  // A stale snapshot makes owner NULL and aborts the whole D1 batch.
  // Successful user mutations append a request, so this doubles as a per-owner revision.
  if (revision !== undefined)
    return db.prepare(
      `INSERT INTO finance_requests (id, owner, created, method, path, payload_hash, status, response)
       VALUES (?, CASE WHEN (${financeRevisionSql}) = ? THEN ? END, ?, ?, ?, ?, ?, ?)`,
    ).bind(requestId, owner, revision, owner, Date.now(), method, path, payloadHash, status, JSON.stringify(response));

  return db
    .prepare(
      "INSERT INTO finance_requests (id, owner, created, method, path, payload_hash, status, response) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      requestId,
      owner,
      Date.now(),
      method,
      path,
      payloadHash,
      status,
      JSON.stringify(response),
    );
}
const financeRevisionSql = "SELECT COALESCE(MAX(rowid), 0) FROM finance_requests WHERE owner = ?";
async function financeRevision(db: D1Database, owner: string) {
  return (await db.prepare(`SELECT (${financeRevisionSql}) AS revision`)
    .bind(owner).first<{ revision: number }>())?.revision ?? 0;
}
async function syncRecurrences(db: D1Database, owner: string) {
  const { results } = await db
    .prepare(
      "SELECT id, data FROM finance_records WHERE owner = ? AND kind = 'recurrences' ORDER BY created, id",
    )
    .bind(owner)
    .all<{ id: string; data: string }>();
  const cutoff = today();
  const statements: D1PreparedStatement[] = [];
  for (const row of results) {
    let recurrence: Omit<Recurrence, "id">;
    try {
      recurrence = JSON.parse(row.data) as Omit<Recurrence, "id">;
    } catch {
      continue;
    }
    if (!recurrence.active || recurrence.nextDate > cutoff) continue;
    let nextDate = recurrence.nextDate;
    let generated = 0;
    while (
      nextDate <= cutoff &&
      generated < 120 &&
      (!recurrence.endDate || nextDate <= recurrence.endDate)
    ) {
      statements.push(
        insert(db, owner, "transactions", {
          title: recurrence.title,
          amount: recurrence.amount,
          type: recurrence.type,
          category: recurrence.category,
          ...(recurrence.subcategory
            ? { subcategory: recurrence.subcategory }
            : {}),
          ...(recurrence.tags?.length ? { tags: recurrence.tags } : {}),
          accountId: recurrence.accountId,
          date: nextDate,
          status: "pending",
          installments: 1,
          recurrenceId: row.id,
        }));
      const following = nextRecurrenceDate(nextDate, recurrence.frequency);
      if (following <= nextDate) break;
      nextDate = following;
      generated += 1;
    }
    const active = !recurrence.endDate || nextDate <= recurrence.endDate;
    if (generated || active !== recurrence.active) {
      statements.push(
        db
          .prepare(
            "UPDATE finance_records SET data = ? WHERE id = ? AND owner = ? AND kind = 'recurrences'",
          )
          .bind(
            JSON.stringify({ ...recurrence, nextDate, active }),
            row.id,
            owner,
          ),
      );
    }
  }
  if (statements.length) await db.batch(statements);
}
type IncomePlanInput = z.infer<typeof schemas.incomePlans>;
function normalizeIncomePlan(
  input: IncomePlanInput,
  previous?: IncomePlan,
): Omit<IncomePlan, "id"> {
  const normalized: Omit<IncomePlan, "id"> = {
    title: input.title,
    amount: input.amount,
    ...(input.accountId ? { accountId: input.accountId } : {}),
    ...(input.dayOfMonth ? { dayOfMonth: input.dayOfMonth } : {}),
    startMonth: input.startMonth,
    active: input.automatic && input.active,
    automatic: input.automatic,
    businessDayRule: "previous_business_day",
  };
  if (input.automatic && input.dayOfMonth) {
    const requestedPeriod =
      input.nextPeriod ?? previous?.nextPeriod ?? input.startMonth;
    const nextPeriod =
      requestedPeriod < input.startMonth ? input.startMonth : requestedPeriod;
    normalized.nextPeriod = nextPeriod;
    normalized.nextDate = scheduledIncomeDate(
      nextPeriod,
      input.dayOfMonth,
    );
  }
  return normalized;
}
async function syncIncomePlans(db: D1Database, owner: string) {
  const { results } = await db
    .prepare(
      "SELECT id, data FROM finance_records WHERE owner = ? AND kind = 'incomePlans' ORDER BY created, id",
    )
    .bind(owner)
    .all<{ id: string; data: string }>();
  const cutoff = today();
  const statements: D1PreparedStatement[] = [];
  for (const row of results) {
    let plan: Omit<IncomePlan, "id">;
    try {
      plan = JSON.parse(row.data) as Omit<IncomePlan, "id">;
    } catch {
      continue;
    }
    if (
      !plan.automatic ||
      !plan.active ||
      !plan.accountId ||
      !plan.dayOfMonth ||
      !plan.startMonth
    )
      continue;
    let nextPeriod = plan.nextPeriod ?? plan.startMonth;
    let nextDate = scheduledIncomeDate(nextPeriod, plan.dayOfMonth);
    let generated = 0;
    while (nextDate <= cutoff && generated < 120) {
      statements.push(
        insertIfMissing(
          db,
          owner,
          "transactions",
          {
            title: plan.title,
            amount: plan.amount,
            type: "income",
            category: "Salário",
            accountId: plan.accountId,
            date: nextDate,
            status: "paid",
            installments: 1,
            incomePlanId: row.id,
            incomePeriod: nextPeriod,
          },
          `income-plan:${row.id}:${nextPeriod}`,
        ),
      );
      const following = addMonths(`${nextPeriod}-01`, 1).slice(0, 7);
      if (following <= nextPeriod) break;
      nextPeriod = following;
      nextDate = scheduledIncomeDate(nextPeriod, plan.dayOfMonth);
      generated += 1;
    }
    if (
      generated ||
      plan.nextPeriod !== nextPeriod ||
      plan.nextDate !== nextDate
    ) {
      statements.push(
        db
          .prepare(
            "UPDATE finance_records SET data = ? WHERE id = ? AND owner = ? AND kind = 'incomePlans'",
          )
          .bind(
            JSON.stringify({ ...plan, nextPeriod, nextDate }),
            row.id,
            owner,
          ),
      );
    }
  }
  if (statements.length) await db.batch(statements);
}
async function body(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    throw new HttpError(415, "Envie dados em JSON.");
  if (Number(request.headers.get("content-length") ?? 0) > 16000)
    throw new HttpError(413, "Solicitação muito grande.");
  const reader = request.body?.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  if (reader) {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16000) {
        await reader.cancel();
        throw new HttpError(413, "Solicitação muito grande.");
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const text = new TextDecoder().decode(bytes);
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "Dados inválidos.");
  }
}

const authSchemas = {
  register: z
    .object({
      name: z.string().trim().min(2, "Informe seu nome.").max(80),
      email: z.string().trim().email("Informe um e-mail válido.").max(254),
      password: z
        .string()
        .min(8, "A senha precisa ter pelo menos 8 caracteres.")
        .max(128),
      privacyAccepted: z
        .boolean()
        .refine((value) => value, {
          message: "Confirme a política de privacidade para criar sua conta.",
        }),
    })
    .strict(),
  login: z
    .object({
      email: z.string().trim().email("Informe um e-mail válido.").max(254),
      password: z.string().min(1, "Informe sua senha.").max(128),
    })
    .strict(),
};
function toBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
function fromBase64Url(value: string) {
  const normalized =
    value.replace(/-/g, "+").replace(/_/g, "/") +
    "===".slice((value.length + 3) % 4);
  const binary = atob(normalized);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}
function hex(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
async function digestText(value: string) {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}
async function hashPassword(
  password: string,
  salt: Uint8Array,
  iterations = PASSWORD_ITERATIONS,
) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: salt as unknown as BufferSource,
      iterations,
      hash: "SHA-256",
    },
    key,
    256,
  );
  return toBase64Url(new Uint8Array(bits));
}
async function createPasswordHash(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: toBase64Url(salt), hash: await hashPassword(password, salt) };
}
async function verifyPassword(
  password: string,
  storedHash: string,
  storedSalt: string,
  iterations: number,
) {
  try {
    return (
      (await hashPassword(password, fromBase64Url(storedSalt), iterations)) ===
      storedHash
    );
  } catch {
    return false;
  }
}
function cookieValue(request: Request, name: string) {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}
function sessionCookie(token: string, url: URL, maxAge = SESSION_TTL_SECONDS) {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}
function clearSessionCookie(url: URL) {
  return sessionCookie("", url, 0);
}
function enforceAuthRateLimit(request: Request) {
  const now = Date.now();
  for (const [key, entry] of authAttempts) {
    if (entry.reset <= now) authAttempts.delete(key);
  }
  const clientKey = request.headers.get("CF-Connecting-IP")?.trim() || "direct";
  const current = authAttempts.get(clientKey);
  if (!current || current.reset <= now) {
    authAttempts.set(clientKey, { count: 1, reset: now + AUTH_RATE_WINDOW_MS });
    return;
  }
  if (current.count >= AUTH_RATE_LIMIT)
    throw new HttpError(
      429,
      "Muitas tentativas de acesso. Aguarde um minuto e tente novamente.",
    );
  current.count += 1;
}
function sameOrigin(request: Request, url: URL) {
  const origin = request.headers.get("origin");
  if (
    !origin ||
    origin !== url.origin ||
    request.headers.get("sec-fetch-site") === "cross-site"
  )
    throw new HttpError(403, "Origem não autorizada.");
}
async function currentUser(
  db: D1Database,
  request: Request,
): Promise<AppUser | null> {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await digestText(token);
  return (
    (await db
      .prepare(
        "SELECT u.id, u.email, u.name FROM app_sessions s INNER JOIN app_users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires > ?",
      )
      .bind(tokenHash, Date.now())
      .first<AppUser>()) ?? null
  );
}
async function issueSession(db: D1Database, userId: string) {
  const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  const statement = db
    .prepare(
      "INSERT INTO app_sessions (id, user_id, token_hash, created, expires) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(
      crypto.randomUUID(),
      userId,
      await digestText(token),
      now,
      now + SESSION_TTL_SECONDS * 1000,
    );
  return { token, statement };
}
function publicUser(user: AppUser) {
  return { id: user.id, email: user.email, name: user.name };
}
async function handleAuth(
  request: Request,
  env: Env,
  url: URL,
  path: string[],
) {
  if (!env.DB)
    throw new HttpError(503, "O serviço de contas ainda não está disponível.");
  const action = path[1];
  if (request.method === "GET" && action === "session") {
    const user = await currentUser(env.DB, request);
    return json({
      authenticated: !!user,
      user: user ? publicUser(user) : null,
    });
  }
  if (request.method !== "POST")
    throw new HttpError(405, "Operação não permitida.");
  sameOrigin(request, url);
  if (action === "logout") {
    const token = cookieValue(request, SESSION_COOKIE);
    if (token)
      await env.DB.prepare("DELETE FROM app_sessions WHERE token_hash = ?")
        .bind(await digestText(token))
        .run();
    return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie(url) });
  }
  if (action !== "register" && action !== "login")
    throw new HttpError(404, "Rota não encontrada.");
  enforceAuthRateLimit(request);
  const input = await body(request);
  const parsed = (
    action === "register" ? authSchemas.register : authSchemas.login
  ).safeParse(input);
  if (!parsed.success)
    throw new HttpError(
      400,
      parsed.error.issues.map((i) => i.message).join(" "),
    );
  if (action === "register") {
    const data = authSchemas.register.parse(input);
    const normalizedEmail = data.email.toLowerCase();
    const existing = await env.DB.prepare(
      "SELECT id FROM app_users WHERE email = ?",
    )
      .bind(normalizedEmail)
      .first();
    if (existing)
      throw new HttpError(409, "Já existe uma conta com este e-mail.");
    const password = await createPasswordHash(data.password);
    const user = {
      id: crypto.randomUUID(),
      email: normalizedEmail,
      name: data.name,
    };
    const session = await issueSession(env.DB, user.id);
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO app_users (id, email, name, password_hash, password_salt, password_iterations, created) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ).bind(
          user.id,
          user.email,
          user.name,
          password.hash,
          password.salt,
          PASSWORD_ITERATIONS,
          Date.now(),
        ),
        session.statement,
      ]);
    } catch (error) {
      if (String(error).toLowerCase().includes("unique"))
        throw new HttpError(409, "Já existe uma conta com este e-mail.");
      throw error;
    }
    return json({ ok: true, user: publicUser(user) }, 201, {
      "Set-Cookie": sessionCookie(session.token, url),
    });
  }
  const data = authSchemas.login.parse(input);
  const user = await env.DB.prepare(
    "SELECT id, email, name, password_hash, password_salt, password_iterations FROM app_users WHERE email = ?",
  )
    .bind(data.email.toLowerCase())
    .first<
      AppUser & {
        password_hash: string;
        password_salt: string;
        password_iterations: number;
      }
    >();
  if (
    !user ||
    !(await verifyPassword(
      data.password,
      user.password_hash,
      user.password_salt,
      user.password_iterations,
    ))
  )
    throw new HttpError(401, "E-mail ou senha incorretos.");
  const session = await issueSession(env.DB, user.id);
  await session.statement.run();
  return json({ ok: true, user: publicUser(user) }, 200, {
    "Set-Cookie": sessionCookie(session.token, url),
  });
}
export async function handleApi(request: Request, env: Env): Promise<Response> {
  try {
    const url = new URL(request.url);
    const path = url.pathname
      .replace(/^\/api\/?/, "")
      .split("/")
      .filter(Boolean)
      .map(decodePathSegment);
    if (path[0] === "auth") return await handleAuth(request, env, url, path);
    const sessionUser = env.DB ? await currentUser(env.DB, request) : null;
    const owner = sessionUser?.id;
    if (!owner)
      throw new HttpError(
        401,
        "Entre na sua conta para acessar suas finanças.",
      );
    if (!env.DB)
      throw new HttpError(
        503,
        "Não foi possível acessar seus dados. Tente novamente.",
      );
    if (request.method === "GET" && path[0] === "state") {
      await syncIncomePlans(env.DB, owner);
      await syncRecurrences(env.DB, owner);
      return json(await readState(env.DB, owner));
    }
    if (!["POST", "PUT", "DELETE"].includes(request.method))
      throw new HttpError(405, "Operação não permitida.");
    const origin = request.headers.get("origin");
    if (
      !origin ||
      origin !== url.origin ||
      request.headers.get("sec-fetch-site") === "cross-site"
    )
      throw new HttpError(403, "Origem não autorizada.");
    const key = request.headers.get("idempotency-key");
    if (!key || !z.string().uuid().safeParse(key).success)
      throw new HttpError(400, "Chave de operação inválida.");
    const requestId = owner + ":" + key;
    const input = request.method === "DELETE" ? undefined : await body(request);
    const payloadHash = await digestText(
      request.method === "DELETE" ? "" : JSON.stringify(input),
    );
    const protectedWrite = ["accounts", "goals", "transactions"].includes(path[0]);
    const revision = protectedWrite ? await financeRevision(env.DB, owner) : undefined;
    const replay = async () => {
      const prior = await env.DB.prepare(
        "SELECT method, path, payload_hash, status, response FROM finance_requests WHERE id = ? AND owner = ?",
      )
        .bind(requestId, owner)
        .first<{
          method?: string;
          path?: string;
          payload_hash?: string;
          status?: number;
          response?: string;
        }>();
      if (!prior) return;
      if (
        prior.method &&
        (prior.method !== request.method ||
          prior.path !== url.pathname ||
          prior.payload_hash !== payloadHash)
      )
        throw new HttpError(
          409,
          "Esta chave de operação já foi usada para outro pedido.",
        );
      if (prior.response && prior.status) {
        try {
          return json(JSON.parse(prior.response), prior.status);
        } catch {
          // Fall through to the generic replay response for legacy rows.
        }
      }
      return json({ ok: true, replayed: true });
    };
    const recorded = await replay();
    if (recorded) return recorded;
    const recent = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM finance_requests WHERE owner = ? AND created > ?",
    )
      .bind(owner, Date.now() - 60000)
      .first<{ count: number }>();
    if ((recent?.count ?? 0) >= 90)
      throw new HttpError(
        429,
        "Muitas alterações de uma vez. Aguarde um minuto.",
      );
    if (path[0] === "onboarding") {
      const parsed = onboardingSchema.safeParse(input);
      if (!parsed.success)
        throw new HttpError(
          400,
          parsed.error.issues
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; "),
        );
      const accountId = crypto.randomUUID();
      const created: Record<string, string> = { accountId };
      const onboardingStatements: D1PreparedStatement[] = [
        insert(env.DB, owner, "accounts", parsed.data.account, accountId),
      ];
      if (parsed.data.income) {
        const incomePlanId = crypto.randomUUID();
        created.incomePlanId = incomePlanId;
        onboardingStatements.push(
          insert(
            env.DB,
            owner,
            "incomePlans",
            parsed.data.income,
            incomePlanId,
          ),
        );
      }
      if (parsed.data.goal) {
        const goalId = crypto.randomUUID();
        created.goalId = goalId;
        onboardingStatements.push(
          insert(env.DB, owner, "goals", parsed.data.goal, goalId),
        );
      }
      const responsePayload = { ok: true, id: accountId, created };
      onboardingStatements.push(
        idempotencyStatement(
          env.DB,
          requestId,
          owner,
          request.method,
          url.pathname,
          payloadHash,
          201,
          responsePayload,
        ),
      );
      await env.DB.batch(onboardingStatements);
      return json(responsePayload, 201);
    }
    const kind = path[0] as keyof typeof schemas;
    if (!Object.hasOwn(schemas, kind))
      throw new HttpError(404, "Recurso não encontrado.");
    const state = await readState(env.DB, owner);
    const concurrentError = () => new HttpError(409, "Os dados mudaram enquanto você editava. Tente salvar novamente.");
    if (revision !== undefined && await financeRevision(env.DB, owner) !== revision) {
      const recorded = await replay();
      if (recorded) return recorded;
      throw concurrentError();
    }
    const list = state[kind];
    const record = path[1] ? list.find((r) => r.id === path[1]) : undefined;
    if (path[1] && !record)
      throw new HttpError(404, "Registro não encontrado.");
    if (request.method !== "POST" && !record)
      throw new HttpError(404, "Registro não encontrado.");
    const createdIds: string[] = [];
    const statements: D1PreparedStatement[] = [];
    if (request.method === "DELETE") {
      if (kind === "accounts" && state.goals.some((goal) => goal.accountId === record!.id))
        throw new HttpError(409, "Esta conta possui metas vinculadas.");
      if (kind === "goals" && (
        (record as Goal).openingReserved ||
        state.transactions.some((transaction) => transaction.toGoalId === record!.id || transaction.fromGoalId === record!.id)
      ))
        throw new HttpError(409, "Esta meta possui saldo inicial ou movimentações no histórico.");
      if (kind === "transactions" && isGoalTransfer(record as Transaction)) {
        const conflict = goalTransferConflict(state, today(), record as Transaction);
        if (conflict) throw new HttpError(409, conflict);
      }
      if (
        kind === "accounts" &&
        state.transactions.some(
          (t) => t.accountId === record!.id || t.toId === record!.id,
        )
      )
        throw new HttpError(
          409,
          "Esta conta possui lançamentos. Exclua ou mova os lançamentos primeiro.",
        );
      if (
        kind === "accounts" &&
        state.recurrences.some((recurrence) => recurrence.accountId === record!.id)
      )
        throw new HttpError(
          409,
          "Esta conta possui recorrências. Desative ou mova as recorrências primeiro.",
        );
      if (
        kind === "accounts" &&
        state.incomePlans.some(
          (plan) => plan.automatic && plan.accountId === record!.id,
        )
      )
        throw new HttpError(
          409,
          "Esta conta recebe uma renda automática. Desative ou mova o agendamento primeiro.",
        );
      if (
        kind === "categories" &&
        state.categories.some((category) => category.parentId === record!.id)
      )
        throw new HttpError(
          409,
          "Esta categoria possui subcategorias. Exclua as subcategorias primeiro.",
        );
      statements.push(
        env.DB.prepare(
          "DELETE FROM finance_records WHERE id = ? AND owner = ? AND kind = ?",
        ).bind(record!.id, owner, kind),
      );
    } else {
      const parsed = schemas[kind].safeParse(input);
      if (!parsed.success)
        throw new HttpError(
          400,
          parsed.error.issues
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; "),
        );
      let data: object = parsed.data;
      if (kind === "transactions") {
        const t = schemas.transactions.parse(data);
        const account = state.accounts.find((a) => a.id === t.accountId);
        if (!account) throw new HttpError(400, "Escolha uma conta válida.");
        const hasCardInvoiceFields = Boolean(
          t.cardInvoiceId ||
          t.cardInvoicePeriodStart ||
          t.cardInvoicePeriodEnd ||
          t.cardInvoiceDueDate,
        );
        if (
          t.type !== "transfer" &&
          (t.toId || isGoalTransfer(t) || t.invoiceMonth || hasCardInvoiceFields)
        )
          throw new HttpError(
            400,
            "Referências de destino e fatura só podem ser usadas em transferências.",
          );
        if (t.type === "transfer") {
          const dest = state.accounts.find((a) => a.id === t.toId);
          const goalId = t.toGoalId ?? t.fromGoalId;
          const goal = goalId ? state.goals.find((candidate) => candidate.id === goalId) : undefined;
          if (!dest || (!goalId && dest.id === account.id) || account.kind === "credit")
            throw new HttpError(
              400,
              "Escolha contas válidas para a transferência.",
            );
          if (t.status !== "paid")
            throw new HttpError(400, "Transferências devem estar concluídas.");
          if (goalId && (
            (t.toGoalId && t.fromGoalId) ||
            goal?.accountId !== dest.id ||
            dest.kind === "credit" ||
            (t.fromGoalId && dest.id !== account.id)
          ))
            throw new HttpError(400, "Escolha uma meta vinculada à conta de destino. O resgate volta para a conta da meta.");
          if (goalId && t.date > today())
            throw new HttpError(400, "Informe uma data até hoje para movimentar o saldo de uma meta.");
        }
        if (t.type === "transfer") {
          const dest = state.accounts.find((candidate) => candidate.id === t.toId);
          if (dest?.kind !== "credit" && (t.invoiceMonth || hasCardInvoiceFields))
            throw new HttpError(400, "Associe uma fatura a um cartao de credito.");
          if (hasCardInvoiceFields) {
            const completeInvoice = Boolean(
              t.cardInvoiceId &&
              t.cardInvoicePeriodStart &&
              t.cardInvoicePeriodEnd &&
              t.cardInvoiceDueDate,
            );
            if (
              dest?.kind !== "credit" ||
              !completeInvoice ||
              t.cardInvoiceId !== `${dest.id}:${t.cardInvoicePeriodEnd}` ||
              t.cardInvoicePeriodStart! > t.cardInvoicePeriodEnd! ||
              t.cardInvoiceDueDate! < t.cardInvoicePeriodEnd!
            )
              throw new HttpError(400, "A fatura selecionada nao corresponde ao cartao ou ao periodo.");
          }
        }
        if (account.kind === "credit" && t.type === "income")
          throw new HttpError(
            400,
            "Registre o pagamento do cartão como transferência.",
          );
        if (
          t.subcategory &&
          !state.categories.some(
            (category) =>
              category.name === t.subcategory &&
              category.type === (t.type === "income" ? "income" : "expense") &&
              category.parentId ===
                state.categories.find((parent) => parent.name === t.category)
                  ?.id,
          )
        )
          throw new HttpError(400, "Escolha uma subcategoria válida.");
        if (
          t.tags?.some((tagId) => !state.tags.some((tag) => tag.id === tagId))
        )
          throw new HttpError(400, "Existe uma tag inválida no lançamento.");
        if (
          t.installments > 1 &&
          (account.kind !== "credit" || t.type !== "expense")
        )
          throw new HttpError(
            400,
            "Parcelamento disponível para despesas no cartão.",
          );
        if (t.amount < t.installments)
          throw new HttpError(
            400,
            "O valor deve cobrir ao menos um centavo por parcela.",
          );
        const next = { id: record?.id ?? "", ...t };
        const previous = record as Transaction | undefined;
        if (isGoalTransfer(next) || isGoalTransfer(previous)) {
          const conflict = goalTransferConflict(state, today(), previous, next);
          if (conflict) throw new HttpError(409, conflict);
        }
        if (request.method === "PUT") {
          const old = record as Transaction;
          if (
            old.installments &&
            old.installments > 1 &&
            (old.accountId !== account.id ||
              account.kind !== "credit" ||
              t.type !== "expense")
          )
            throw new HttpError(
              400,
              "Edite esta parcela mantendo o cartão e o tipo de despesa originais.",
            );
          if (t.installments > 1)
            throw new HttpError(400, "Cadastre uma nova compra para parcelar.");
          const editedInvoice = account.kind === "credit" && t.type === "expense"
            ? t.date === old.date && old.cardInvoiceId && old.cardInvoicePeriodStart && old.cardInvoicePeriodEnd && old.cardInvoiceDueDate
              ? {
                  id: old.cardInvoiceId,
                  periodStart: old.cardInvoicePeriodStart,
                  periodEnd: old.cardInvoicePeriodEnd,
                  dueDate: old.cardInvoiceDueDate,
                }
              : cardInvoiceForDueDate(account, t.date)
            : undefined;
          const transferCard = t.type === "transfer"
            ? state.accounts.find((candidate) => candidate.id === t.toId && candidate.kind === "credit")
            : undefined;
          const paymentInvoice = transferCard
            ? t.cardInvoiceId
              ? {
                  id: t.cardInvoiceId,
                  periodStart: t.cardInvoicePeriodStart!,
                  periodEnd: t.cardInvoicePeriodEnd!,
                  dueDate: t.cardInvoiceDueDate!,
                }
              : t.invoiceMonth
                ? cardInvoiceForDueMonth(transferCard, t.invoiceMonth)
                : undefined
            : undefined;
          statements.push(
            env.DB.prepare(
              "UPDATE finance_records SET data = ? WHERE id = ? AND owner = ? AND kind = ?",
            ).bind(
              JSON.stringify({
                ...t,
                date: t.date,
                installments: old.installments ?? 1,
                ...(old.groupId ? { groupId: old.groupId } : {}),
                ...(old.installment ? { installment: old.installment } : {}),
                ...(old.purchaseDate
                  ? { purchaseDate: old.purchaseDate }
                  : {}),
                ...(old.recurrenceId
                  ? { recurrenceId: old.recurrenceId }
                  : {}),
                ...(old.incomePlanId
                  ? { incomePlanId: old.incomePlanId }
                  : {}),
                ...(old.incomePeriod
                  ? { incomePeriod: old.incomePeriod }
                  : {}),
                ...(editedInvoice
                  ? {
                      cardInvoiceId: editedInvoice.id,
                      cardInvoicePeriodStart: editedInvoice.periodStart,
                      cardInvoicePeriodEnd: editedInvoice.periodEnd,
                      cardInvoiceDueDate: editedInvoice.dueDate,
                    }
                  : {}),
                ...(paymentInvoice
                  ? {
                      cardInvoiceId: paymentInvoice.id,
                      cardInvoicePeriodStart: paymentInvoice.periodStart,
                      cardInvoicePeriodEnd: paymentInvoice.periodEnd,
                      cardInvoiceDueDate: paymentInvoice.dueDate,
                    }
                  : {}),
              }),
              record!.id,
              owner,
              kind,
            ),
          );
        } else {
          const groupId = crypto.randomUUID();
          const destination = t.type === "transfer"
            ? state.accounts.find((candidate) => candidate.id === t.toId)
            : undefined;
          const paymentInvoice = destination?.kind === "credit"
            ? t.cardInvoiceId
              ? {
                  id: t.cardInvoiceId,
                  periodStart: t.cardInvoicePeriodStart!,
                  periodEnd: t.cardInvoicePeriodEnd!,
                  dueDate: t.cardInvoiceDueDate!,
                }
              : t.invoiceMonth
                ? cardInvoiceForDueMonth(destination, t.invoiceMonth)
                : undefined
            : undefined;
          const first =
            account.kind === "credit" && t.type === "expense"
              ? cardDue(t.date, account.closing, account.due)
              : t.date;
          for (const [i, value] of splitAmount(
            t.amount,
            t.installments,
          ).entries()) {
            const transactionId = crypto.randomUUID();
            createdIds.push(transactionId);
            statements.push(
              insert(env.DB, owner, kind, {
                ...t,
                amount: value,
                date: addMonths(first, i),
                ...(account.kind === "credit" && t.type === "expense"
                  ? { purchaseDate: t.date }
                  : {}),
                groupId,
                installment: i + 1,
                ...(account.kind === "credit" && t.type === "expense"
                  ? (() => {
                      const invoice = cardInvoiceForDueDate(account, addMonths(first, i));
                      return {
                        cardInvoiceId: invoice.id,
                        cardInvoicePeriodStart: invoice.periodStart,
                        cardInvoicePeriodEnd: invoice.periodEnd,
                        cardInvoiceDueDate: invoice.dueDate,
                      };
                    })()
                  : {}),
                ...(paymentInvoice
                  ? {
                      cardInvoiceId: paymentInvoice.id,
                      cardInvoicePeriodStart: paymentInvoice.periodStart,
                      cardInvoicePeriodEnd: paymentInvoice.periodEnd,
                      cardInvoiceDueDate: paymentInvoice.dueDate,
                    }
                  : {}),
              }, transactionId),
            );
          }
        }
      } else {
        if (kind === "accounts" && record && (data as Account).kind === "credit" &&
          state.goals.some((goal) => goal.accountId === record.id))
          throw new HttpError(409, "Uma conta com metas vinculadas não pode ser convertida em cartão.");
        if (kind === "goals") {
          const { initialFunding, ...inputGoal } = schemas.goals.parse(data);
          const previous = record as Goal | undefined;
          const goalId = previous?.id ?? crypto.randomUUID();
          const account = state.accounts.find((candidate) => candidate.id === inputGoal.accountId);
          const linkedBefore = Boolean(previous?.accountId);
          if (inputGoal.accountId && (!account || account.kind === "credit"))
            throw new HttpError(400, "Escolha uma conta válida para vincular à meta.");
          if (linkedBefore && previous?.accountId !== inputGoal.accountId && (
            previous?.openingReserved ||
            state.transactions.some((transaction) => transaction.toGoalId === goalId || transaction.fromGoalId === goalId)
          ))
            throw new HttpError(409, "Uma meta com saldo inicial ou histórico precisa manter a conta vinculada.");
          if (initialFunding && (!account || linkedBefore || !inputGoal.saved))
            throw new HttpError(400, "O saldo inicial é definido ao vincular uma meta com valor guardado.");
          if (account && inputGoal.saved && (linkedBefore || !initialFunding))
            throw new HttpError(400, "Informe de onde vem o valor já guardado ao vincular a meta.");

          const opening = initialFunding === "separate"
            ? { openingReserved: inputGoal.saved, openingReservedDate: today() }
            : previous?.openingReserved
              ? { openingReserved: previous.openingReserved, openingReservedDate: previous.openingReservedDate }
              : {};
          const nextGoal = { ...inputGoal, ...opening, saved: account ? 0 : inputGoal.saved };
          data = nextGoal;
          if (account && initialFunding === "account") {
            const contribution: Transaction = {
              id: crypto.randomUUID(),
              title: "Saldo inicial da meta",
              type: "transfer",
              category: "Transferência",
              accountId: account.id,
              toId: account.id,
              toGoalId: goalId,
              amount: inputGoal.saved,
              date: today(),
              status: "paid",
            };
            const candidate = { ...state, goals: [...state.goals.filter((goal) => goal.id !== goalId), { id: goalId, ...nextGoal }] };
            const conflict = goalTransferConflict(candidate, today(), undefined, contribution);
            if (conflict) throw new HttpError(409, conflict);
            const { id: contributionId, ...entry } = contribution;
            statements.push(insert(env.DB, owner, "transactions", entry, contributionId));
          }
          if (!previous) {
            createdIds.push(goalId);
            statements.push(insert(env.DB, owner, kind, nextGoal, goalId));
          }
        }
        if (kind === "incomePlans") {
          const plan = schemas.incomePlans.parse(data);
          const planAccount = plan.accountId
            ? state.accounts.find((account) => account.id === plan.accountId)
            : undefined;
          if (plan.automatic && !planAccount)
            throw new HttpError(
              400,
              "Escolha a conta que receberá a renda automática.",
            );
          if (planAccount?.kind === "credit")
            throw new HttpError(
              400,
              "A renda automática precisa cair em uma conta bancária ou carteira.",
            );
          if (plan.automatic && plan.dayOfMonth === undefined)
            throw new HttpError(400, "Informe o dia fixo do recebimento.");
          data = normalizeIncomePlan(
            plan,
            record as IncomePlan | undefined,
          );
        }
        if (kind === "recurrences") {
          const recurrence = schemas.recurrences.parse(data);
          const recurrenceAccount = state.accounts.find(
            (account) => account.id === recurrence.accountId,
          );
          if (!recurrenceAccount)
            throw new HttpError(400, "Escolha uma conta válida.");
          if (recurrenceAccount.kind === "credit" && recurrence.type === "income")
            throw new HttpError(
              400,
              "Registre receitas em uma conta que receba dinheiro.",
            );
          if (recurrence.endDate && recurrence.endDate < recurrence.nextDate)
            throw new HttpError(
              400,
              "A data final precisa ser posterior ao próximo lançamento.",
            );
          if (
            recurrence.subcategory &&
            !state.categories.some(
              (category) =>
                category.name === recurrence.subcategory &&
                category.type === recurrence.type &&
                category.parentId ===
                  state.categories.find(
                    (parent) => parent.name === recurrence.category,
                  )?.id,
            )
          )
            throw new HttpError(400, "Escolha uma subcategoria válida.");
          if (
            recurrence.tags?.some(
              (tagId) => !state.tags.some((tag) => tag.id === tagId),
            )
          )
            throw new HttpError(400, "Existe uma tag inválida na recorrência.");
        }
        if (kind === "categories") {
          const category = schemas.categories.parse(data);
          if (category.parentId) {
            const parent = state.categories.find(
              (candidate) => candidate.id === category.parentId,
            );
            if (!parent || parent.type !== category.type)
              throw new HttpError(
                400,
                "A subcategoria precisa pertencer a uma categoria válida.",
              );
            if (record?.id === parent.id)
              throw new HttpError(
                400,
                "Uma categoria não pode ser filha de si mesma.",
              );
          }
          if (
            state.categories.some(
              (candidate) =>
                candidate.id !== record?.id &&
                candidate.type === category.type &&
                candidate.parentId === category.parentId &&
                candidate.name.toLocaleLowerCase() ===
                  category.name.toLocaleLowerCase(),
            )
          )
            throw new HttpError(409, "Já existe uma categoria com este nome.");
        }
        if (kind === "tags") {
          const tag = schemas.tags.parse(data);
          if (
            state.tags.some(
              (candidate) =>
                candidate.id !== record?.id &&
                candidate.name.toLocaleLowerCase() ===
                  tag.name.toLocaleLowerCase(),
            )
          )
            throw new HttpError(409, "Já existe uma tag com este nome.");
        }
        if (kind === "budgets") {
          const b = schemas.budgets.parse(data);
          if (
            state.budgets.some(
              (x) =>
                x.id !== record?.id &&
                x.month === b.month &&
                x.category === b.category,
            )
          )
            throw new HttpError(
              409,
              "Já existe um orçamento para esta categoria neste mês.",
            );
        }
        if (request.method === "PUT") {
          statements.push(
            env.DB.prepare(
              "UPDATE finance_records SET data = ? WHERE id = ? AND owner = ? AND kind = ?",
            ).bind(JSON.stringify(data), record!.id, owner, kind),
          );
        } else if (kind !== "goals") {
          const recordId = crypto.randomUUID();
          createdIds.push(recordId);
          statements.push(insert(env.DB, owner, kind, data, recordId));
        }
      }
    }
    const responseStatus = request.method === "POST" ? 201 : 200;
    const responsePayload = {
      ok: true,
      ...(createdIds[0] ? { id: createdIds[0] } : {}),
    };
    statements.push(
      idempotencyStatement(
        env.DB,
        requestId,
        owner,
        request.method,
        url.pathname,
        payloadHash,
        responseStatus,
        responsePayload,
        revision,
      ),
    );
    try {
      await env.DB.batch(statements);
    } catch (error) {
      const recorded = await replay();
      if (recorded) return recorded;
      if (revision !== undefined && await financeRevision(env.DB, owner) !== revision)
        throw concurrentError();
      throw error;
    }
    return json(responsePayload, responseStatus);
  } catch (error) {
    if (error instanceof HttpError)
      return json({ error: error.message }, error.code);
    console.error(
      "Finance API error",
      error instanceof Error ? error.name : "unknown",
    );
    return json(
      {
        error:
          "Não foi possível concluir a operação. Seus campos foram preservados. Tente novamente.",
      },
      503,
    );
  }
}
export default { fetch: handleApi };
