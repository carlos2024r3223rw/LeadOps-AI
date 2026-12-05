import { buildApp } from "./src/app.js";

let appPromise: ReturnType<typeof buildApp> | undefined;

function healthPayload() {
  const gmailConfigured = process.env.GMAIL_DELIVERY_MODE?.toLowerCase() === "real"
    && Boolean(process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET && process.env.GMAIL_REDIRECT_URI && process.env.GMAIL_TOKEN_ENCRYPTION_KEY);
  return {
    status: "ok",
    mode: process.env.GEMINI_API_KEY && process.env.DEMO_MODE?.toLowerCase() !== "true" ? "gemini" : "demo",
    storage: process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY ? "supabase" : "memory",
    delivery: gmailConfigured ? "gmail" : "simulated",
    orchestration: process.env.N8N_WEBHOOK_URL && (process.env.N8N_SHARED_SECRET?.length ?? 0) >= 32 ? "n8n" : "inline",
  };
}

export default async function handler(request: any, response: any) {
  try {
    const pathname = String(request.url ?? "/").split("?")[0];
    if (request.method === "GET" && pathname === "/health") {
      const origin = request.headers?.origin;
      const allowedOrigins = (process.env.WEB_ORIGIN ?? "http://localhost:5173")
        .split(",").map((value) => value.trim());
      if (typeof origin === "string" && allowedOrigins.includes(origin)) {
        response.setHeader("access-control-allow-origin", origin);
        response.setHeader("vary", "Origin");
      }
      response.statusCode = 200;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(healthPayload()));
      return;
    }

    appPromise ??= buildApp();
    const app = await appPromise;
    await app.ready();
    app.server.emit("request", request, response);
  } catch (error) {
    console.error("Vercel handler failure", error);
    response.statusCode = 500;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ error: "Internal server error" }));
  }
}
