import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "../src/app.js";
import { DemoStore } from "../src/store.js";
import { createRawMessage } from "../src/gmail.js";
import { N8nDispatcher } from "../src/n8n.js";
import vercelHandler from "../index.js";

const validLead = {
  name: "Carlos Méndez",
  email: "carlos@example.com",
  company: "Acme Labs",
  service: "wordpress",
  budget: "$5,000 – $10,000",
  timeline: "6 semanas",
  description: "Necesitamos un sitio corporativo bilingüe con integración al CRM.",
  idempotencyKey: "request-carlos-001",
};

async function createDemoAccess(app: Awaited<ReturnType<typeof buildApp>>) {
  const response = await app.inject({ method: "POST", url: "/v1/demo/session" });
  return { "x-demo-session": response.json().data.sessionId as string };
}

test("health confirms safe demo delivery", async () => {
  const app = await buildApp(new DemoStore());
  const response = await app.inject({ method: "GET", url: "/health" });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: "ok", mode: "demo", storage: "memory", delivery: "simulated", orchestration: "inline" });
  await app.close();
});

test("Vercel health shortcut includes CORS for allowed web origins only", async () => {
  const allowed = process.env.WEB_ORIGIN?.split(",")[0]?.trim() || "http://localhost:5173";
  async function health(origin: string) {
    const headers = new Map<string, string>();
    const response = {
      statusCode: 0,
      setHeader(name: string, value: string) { headers.set(name, value); },
      end(_body: string) {},
    };
    await vercelHandler({ method: "GET", url: "/health", headers: { origin } }, response);
    return { status: response.statusCode, headers };
  }
  const accepted = await health(allowed);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers.get("access-control-allow-origin"), allowed);
  assert.equal(accepted.headers.get("vary"), "Origin");
  const rejected = await health("https://not-allowed.example");
  assert.equal(rejected.headers.has("access-control-allow-origin"), false);
});

test("browser preflight permits protected DELETE and PATCH requests", async () => {
  const app = await buildApp(new DemoStore());
  const origin = process.env.WEB_ORIGIN?.split(",")[0]?.trim() || "http://localhost:5173";
  for (const method of ["DELETE", "PATCH"]) {
    const response = await app.inject({
      method: "OPTIONS",
      url: "/v1/leads/00000000-0000-0000-0000-000000000000",
      headers: { origin, "access-control-request-method": method, "access-control-request-headers": "authorization" },
    });
    assert.equal(response.statusCode, 204);
    assert.equal(response.headers["access-control-allow-origin"], origin);
    assert.match(String(response.headers["access-control-allow-methods"]), new RegExp(method));
    assert.match(String(response.headers["access-control-allow-headers"]), /authorization/i);
  }
  await app.close();
});

test("system checks require access and keep the demo isolated", async () => {
  const app = await buildApp(new DemoStore());
  const anonymous = await app.inject({ method: "GET", url: "/v1/system/checks" });
  assert.equal(anonymous.statusCode, 401);
  const headers = await createDemoAccess(app);
  const demo = await app.inject({ method: "GET", url: "/v1/system/checks", headers });
  assert.equal(demo.statusCode, 200);
  assert.deepEqual(demo.json().data, { storage: "simulated", orchestration: "simulated" });
  await app.close();
});

test("repeated intake returns the same lead", async () => {
  const app = await buildApp(new DemoStore());
  const first = await app.inject({ method: "POST", url: "/v1/public/leads", payload: validLead });
  const second = await app.inject({ method: "POST", url: "/v1/public/leads", payload: validLead });
  assert.equal(first.statusCode, 201);
  assert.equal(second.statusCode, 200);
  assert.equal(first.json().data.id, second.json().data.id);
  assert.equal(second.json().duplicate, true);
  await app.close();
});

test("n8n dispatch and callback are authenticated and idempotent", async () => {
  const workflowSecret = "workflow-test-secret-at-least-32-chars";
  const dispatched: Array<{ leadId: string; idempotencyKey: string }> = [];
  const dispatcher = {
    configured: true,
    required: false,
    async dispatchLeadCreated(event: { leadId: string; idempotencyKey: string }) {
      dispatched.push(event);
    },
    authorizeInternalRequest(secret: string | undefined) {
      return secret === workflowSecret;
    },
  };
  const app = await buildApp(new DemoStore(), undefined, dispatcher);
  const created = await app.inject({
    method: "POST",
    url: "/v1/public/leads",
    payload: { ...validLead, idempotencyKey: "n8n-dispatch-001" },
  });
  const leadId = created.json().data.id as string;
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().orchestration, "n8n");
  assert.equal(dispatched.length, 1);

  const duplicateIntake = await app.inject({
    method: "POST",
    url: "/v1/public/leads",
    payload: { ...validLead, idempotencyKey: "n8n-dispatch-001" },
  });
  assert.equal(duplicateIntake.statusCode, 200);
  assert.equal(duplicateIntake.json().orchestration, "n8n_retry");
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[0]!.idempotencyKey, dispatched[1]!.idempotencyKey);

  const unauthorized = await app.inject({
    method: "POST",
    url: "/v1/internal/workflows/lead-analysis",
    payload: dispatched[0],
  });
  assert.equal(unauthorized.statusCode, 401);

  const processed = await app.inject({
    method: "POST",
    url: "/v1/internal/workflows/lead-analysis",
    headers: { "x-leadops-workflow-secret": workflowSecret },
    payload: dispatched[0],
  });
  assert.equal(processed.statusCode, 200);
  assert.equal(processed.json().data.status, "needs_review");

  const repeated = await app.inject({
    method: "POST",
    url: "/v1/internal/workflows/lead-analysis",
    headers: { "x-leadops-workflow-secret": workflowSecret },
    payload: dispatched[0],
  });
  assert.equal(repeated.statusCode, 200);
  assert.equal(repeated.json().data.executions.length, 1);
  await app.close();
});

test("n8n dispatcher sends a minimal authenticated event", async () => {
  const secret = "s".repeat(32);
  let capturedUrl = "";
  let capturedInit: RequestInit | undefined;
  const dispatcher = new N8nDispatcher(
    "https://n8n.example.test/webhook/leadops-lead-received",
    secret,
    false,
    (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedInit = init;
      return new Response(null, { status: 202 });
    }) as typeof fetch,
  );

  await dispatcher.dispatchLeadCreated({ leadId: "00000000-0000-4000-8000-000000000001", idempotencyKey: "lead-analysis:test-key" });
  assert.equal(dispatcher.configured, true);
  assert.equal(dispatcher.authorizeInternalRequest(secret), true);
  assert.equal(dispatcher.authorizeInternalRequest(`${secret}x`), false);
  assert.equal(capturedUrl, "https://n8n.example.test/webhook/leadops-lead-received");
  assert.equal((capturedInit?.headers as Record<string, string>)["X-LeadOps-Workflow-Secret"], secret);
  const payload = JSON.parse(String(capturedInit?.body));
  assert.deepEqual(Object.keys(payload).sort(), ["event", "idempotencyKey", "leadId", "occurredAt", "version"]);
  assert.equal(payload.event, "lead.received");
});

test("analysis, approval and sending are idempotent", async () => {
  const app = await buildApp(new DemoStore());
  const headers = await createDemoAccess(app);
  const created = await app.inject({ method: "POST", url: "/v1/leads", headers, payload: { ...validLead, idempotencyKey: "flow-unique-001" } });
  const id = created.json().data.id as string;
  const analyzed = await app.inject({ method: "POST", url: `/v1/leads/${id}/process`, headers });
  assert.equal(analyzed.json().data.status, "needs_review");
  const firstSend = await app.inject({ method: "POST", url: `/v1/leads/${id}/approve`, headers });
  const repeatedSend = await app.inject({ method: "POST", url: `/v1/leads/${id}/approve`, headers });
  assert.equal(firstSend.json().data.status, "sent");
  assert.equal(repeatedSend.json().duplicate, true);
  assert.equal(firstSend.json().data.providerMessageId, repeatedSend.json().data.providerMessageId);
  await app.close();
});

test("the selected reply language is preserved", async () => {
  const app = await buildApp(new DemoStore());
  const headers = await createDemoAccess(app);
  const created = await app.inject({
    method: "POST",
    url: "/v1/leads",
    headers,
    payload: { ...validLead, preferredLanguage: "en", idempotencyKey: "english-lead-001" },
  });
  const id = created.json().data.id as string;
  const analyzed = await app.inject({ method: "POST", url: `/v1/leads/${id}/process`, headers });
  assert.equal(analyzed.json().data.preferredLanguage, "en");
  assert.match(analyzed.json().data.draft.body, /^Hi Carlos,/);
  await app.close();
});

test("the private inbox rejects anonymous access", async () => {
  const app = await buildApp(new DemoStore());
  const response = await app.inject({ method: "GET", url: "/v1/leads" });
  assert.equal(response.statusCode, 401);
  await app.close();
});

test("only portfolio administrators can delete leads; demo and anonymous sessions cannot", async () => {
  const store = new DemoStore();
  const authenticate = async (header: string | undefined) => header === "Bearer admin-test"
    ? { id: "admin-test", role: "portfolio_admin" as const }
    : header === "Bearer operator-test" ? { id: "operator-test", role: "lead_operator" as const } : undefined;
  const app = await buildApp(store, undefined, undefined, authenticate);
  const created = await app.inject({ method: "POST", url: "/v1/public/leads", payload: { ...validLead, idempotencyKey: "delete-test-001" } });
  const id = created.json().data.id as string;
  const path = `/v1/leads/${id}`;
  const demoHeaders = await createDemoAccess(app);

  assert.equal((await app.inject({ method: "DELETE", url: path })).statusCode, 401);
  assert.equal((await app.inject({ method: "DELETE", url: path, headers: demoHeaders })).statusCode, 403);
  assert.equal((await app.inject({ method: "DELETE", url: path, headers: { authorization: "Bearer operator-test" } })).statusCode, 403);
  assert.ok(store.get(id));

  const adminHeaders = { authorization: "Bearer admin-test" };
  assert.equal((await app.inject({ method: "DELETE", url: path, headers: adminHeaders })).statusCode, 200);
  assert.equal(store.get(id), undefined);
  assert.equal((await app.inject({ method: "GET", url: "/v1/leads", headers: adminHeaders })).json().data.some((lead: { id: string }) => lead.id === id), false);
  assert.equal((await app.inject({ method: "DELETE", url: path, headers: adminHeaders })).statusCode, 404);
  assert.equal((await app.inject({ method: "DELETE", url: "/v1/leads/not-a-uuid", headers: adminHeaders })).statusCode, 400);
  await app.close();
});

test("deleting one lead clears its related demo state without changing other leads", () => {
  const store = new DemoStore();
  const other = store.get("lead_demo_002");
  const target = store.get("lead_demo_001");
  assert.ok(target?.activities.length && target.executions.length);
  assert.equal(store.delete(target.id), true);
  const snapshot = store.snapshot();
  assert.equal(snapshot.leads.some((lead) => lead.id === target.id), false);
  assert.deepEqual(store.get("lead_demo_002"), other);
});

test("a failed deletion leaves the lead available", async () => {
  class FailingStore extends DemoStore {
    override delete(_id: string): boolean { throw new Error("Database deletion failed"); }
  }
  const store = new FailingStore();
  const app = await buildApp(store, undefined, undefined, async (header) => header === "Bearer admin-test" ? { id: "admin-test", role: "portfolio_admin" } : undefined);
  const created = await app.inject({ method: "POST", url: "/v1/public/leads", payload: { ...validLead, idempotencyKey: "delete-failure-001" } });
  const id = created.json().data.id as string;
  const headers = { authorization: "Bearer admin-test" };
  const deletion = await app.inject({ method: "DELETE", url: `/v1/leads/${id}`, headers });
  assert.equal(deletion.statusCode, 500);
  assert.ok(store.get(id));
  assert.equal((await app.inject({ method: "GET", url: `/v1/leads/${id}`, headers })).statusCode, 200);
  await app.close();
});

test("demo sessions are isolated", async () => {
  const app = await buildApp(new DemoStore());
  const firstHeaders = await createDemoAccess(app);
  const secondHeaders = await createDemoAccess(app);
  const created = await app.inject({ method: "POST", url: "/v1/leads", headers: firstHeaders, payload: { ...validLead, idempotencyKey: "isolated-demo-001" } });
  const firstList = await app.inject({ method: "GET", url: "/v1/leads", headers: firstHeaders });
  const secondList = await app.inject({ method: "GET", url: "/v1/leads", headers: secondHeaders });
  assert.equal(firstList.json().data.some((lead: { id: string }) => lead.id === created.json().data.id), true);
  assert.equal(secondList.json().data.some((lead: { id: string }) => lead.id === created.json().data.id), false);
  await app.close();
});

test("demo sessions report simulated Gmail without exposing a connect flow", async () => {
  const app = await buildApp(new DemoStore(), undefined);
  const headers = await createDemoAccess(app);
  const status = await app.inject({ method: "GET", url: "/v1/integrations/gmail/status", headers });
  assert.equal(status.statusCode, 200);
  assert.deepEqual(status.json().data, { mode: "simulated", configured: false, connected: false });
  await app.close();
});

test("Gmail messages use deterministic Message-ID and base64url MIME", () => {
  const raw = createRawMessage({
    ownerUserId: "admin",
    to: "client@example.com",
    subject: "Propuesta para migración",
    body: "Hola,\n\nGracias por escribirnos.",
    messageId: "leadops-test@example.local",
  }, "sender@example.com");
  const mime = Buffer.from(raw, "base64url").toString("utf8");
  assert.match(mime, /Message-ID: <leadops-test@example\.local>/);
  assert.match(mime, /To: client@example\.com/);
  assert.match(mime, /Subject: =\?UTF-8\?B\?/);
  assert.match(mime, /Content-Transfer-Encoding: base64/);
});

