import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const production = process.env.NODE_ENV === "production";
const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? process.env.KANICHAM_PORT ?? 3002);
const apiKey = process.env.FREELLMAPI_API_KEY?.trim();
const accessCode = process.env.KANICHAM_ACCESS_CODE?.trim();
const apiBaseUrl = new URL(process.env.FREELLMAPI_BASE_URL ?? "http://127.0.0.1:3001/v1");
const maxBodyBytes = 32 * 1024;
const sessionLifetimeMs = 12 * 60 * 60 * 1000;
const maxChatsPerMinute = 10;
const staticAiMarker = '<meta name="kanicham-local-ai" content="demo">';
const localAiMarker = '<meta name="kanicham-local-ai" content="local">';
const sessions = new Map();
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

const deskInstructions = {
  home: "You are the Chief desk, coordinating Kanicham's research, product, market, response, and rollout work. Separate facts from assumptions and suggest clear next steps.",
  boss: "You are the Chief desk, coordinating Kanicham's research, product, market, response, and rollout work. Separate facts from assumptions and suggest clear next steps.",
  research: "You are Kanicham's research assistant. Never invent studies, products, statistics, or citations. Say when current, source-verified research is needed and propose search terms or source types.",
  rnd: "You are Kanicham's R&D assistant. Treat device designs as concepts until field-tested. Identify engineering assumptions and propose safe, testable next steps.",
  sales: "You are Kanicham's market and sales assistant. Do not invent market sizes, prices, buyers, or partnerships. Recommend validation with local fishing communities and cooperatives.",
  website: "You are Kanicham's website and demo assistant. Help explain the concept honestly, distinguishing planned features from working product capabilities.",
  response: "You are Kanicham's response-operations planning assistant. SOS delivery, GPS, staffing, and SAR handoff are not implemented. Never imply an alert was transmitted or a rescue service was contacted.",
  deployment: "You are Kanicham's deployment and support planning assistant. Consider training, repairs, connectivity, alert ownership, privacy, and local operating agreements. Do not claim a product or service is currently available."
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error("PORT or KANICHAM_PORT must be a port number between 1024 and 65535.");
}

if (
  !["http:", "https:"].includes(apiBaseUrl.protocol) ||
  (apiBaseUrl.protocol === "http:" && !loopbackHosts.has(apiBaseUrl.hostname)) ||
  (production && (apiBaseUrl.protocol !== "https:" || loopbackHosts.has(apiBaseUrl.hostname))) ||
  apiBaseUrl.username ||
  apiBaseUrl.password ||
  apiBaseUrl.search ||
  apiBaseUrl.hash
) {
  throw new Error("FREELLMAPI_BASE_URL must use HTTPS online; HTTP is allowed only for a local FreeLLMAPI server.");
}

if (production && !apiKey) {
  throw new Error("Set FREELLMAPI_API_KEY in the hosting service environment.");
}

if (production && (!accessCode || accessCode.length < 24)) {
  throw new Error("Set KANICHAM_ACCESS_CODE to a private code at least 24 characters long.");
}

const normalizedApiBaseUrl = apiBaseUrl.toString().replace(/\/+$/, "");

function setSecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
  );
}

function sendJson(res, status, payload) {
  setSecurityHeaders(res);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function sendHtml(res, status, html) {
  setSecurityHeaders(res);
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
}

const loginPage = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in · Kanicham</title>
  <style>
    * { box-sizing: border-box; }
    body { min-height: 100vh; margin: 0; display: grid; place-items: center; padding: 20px; background: #e8f1fa; color: #0f253e; font: 16px/1.5 system-ui, sans-serif; }
    main { width: min(100%, 390px); padding: 28px; border: 1px solid #cbd5e1; border-radius: 16px; background: white; box-shadow: 0 18px 40px #0f253e24; }
    h1 { margin: 0 0 8px; font-size: 24px; }
    p { margin: 0 0 20px; color: #475569; }
    label { display: grid; gap: 7px; font-size: 14px; font-weight: 700; }
    input, button { width: 100%; min-height: 44px; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 8px; font: inherit; }
    button { margin-top: 14px; border: 0; background: #1b3d66; color: white; font-weight: 700; cursor: pointer; }
    button:disabled { opacity: .6; cursor: wait; }
    #message { min-height: 24px; margin: 12px 0 0; color: #a33b2f; font-size: 13px; }
  </style>
</head>
<body>
  <main>
    <h1>Kanicham private workspace</h1>
    <p>Enter the access code provided by the project owner.</p>
    <form id="login-form">
      <label for="access-code">Access code<input id="access-code" type="password" maxlength="256" autocomplete="current-password" required></label>
      <button type="submit">Continue</button>
      <p id="message" aria-live="polite"></p>
    </form>
  </main>
  <script>
    const form = document.getElementById("login-form");
    const input = document.getElementById("access-code");
    const message = document.getElementById("message");
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const button = form.querySelector("button");
      button.disabled = true;
      message.textContent = "Checking access code…";
      try {
        const response = await fetch("/api/login", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ accessCode: input.value })
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not sign in.");
        window.location.replace("/");
      } catch (error) {
        message.textContent = error.message || "Could not sign in. Try again.";
        input.focus();
      } finally {
        button.disabled = false;
      }
    });
  </script>
</body>
</html>`;

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originUrl = new URL(origin);
    const forwardedProtocol = req.headers["x-forwarded-proto"]?.split(",").at(-1)?.trim();
    const requestProtocol = forwardedProtocol || (req.socket.encrypted ? "https" : "http");
    return originUrl.host === req.headers.host && originUrl.protocol === `${requestProtocol}:`;
  } catch {
    return false;
  }
}

function getSession(req) {
  const cookie = req.headers.cookie?.split(";").map(value => value.trim())
    .find(value => value.startsWith("kanicham_session="));
  const id = cookie?.slice("kanicham_session=".length);
  const session = id && sessions.get(id);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(id);
    return null;
  }
  return session;
}

function requireSession(req) {
  const session = accessCode ? getSession(req) : { chatRequests: [] };
  if (!session) throw new HttpError(401, "Please sign in to use Kanicham.");
  return session;
}

function setSessionCookie(res, id) {
  const secure = production ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `kanicham_session=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionLifetimeMs / 1000}${secure}`
  );
}

function clearSessionCookie(res) {
  const secure = production ? "; Secure" : "";
  res.setHeader("Set-Cookie", `kanicham_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`);
}

function verifyAccessCode(candidate) {
  if (typeof candidate !== "string" || candidate.length > 256 || !accessCode) return false;
  const expectedHash = createHash("sha256").update(accessCode).digest();
  const candidateHash = createHash("sha256").update(candidate).digest();
  return timingSafeEqual(expectedHash, candidateHash);
}

function enforceChatLimit(session) {
  const now = Date.now();
  session.chatRequests = session.chatRequests.filter(time => time > now - 60_000);
  if (session.chatRequests.length >= maxChatsPerMinute) {
    throw new HttpError(429, "Usage limit reached. Wait a minute before sending another question.");
  }
  session.chatRequests.push(now);
}

async function readJsonBody(req) {
  const chunks = [];
  let length = 0;

  for await (const chunk of req) {
    length += chunk.length;
    if (length > maxBodyBytes) {
      throw new HttpError(413, "Request is too large.");
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Request body must be valid JSON.");
  }
}

async function fetchFreeLlmApi(path, options = {}, timeoutMs = 12000) {
  let response;
  try {
    response = await fetch(`${normalizedApiBaseUrl}/${path}`, {
      ...options,
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      throw new HttpError(504, "FreeLLMAPI took too long to respond.");
    }
    throw new HttpError(502, "Cannot reach the configured FreeLLMAPI address.");
  }

  if (!response.ok) {
    throw new HttpError(
      502,
      `FreeLLMAPI returned HTTP ${response.status}. Check its provider keys and the selected model.`
    );
  }

  try {
    return await response.json();
  } catch {
    throw new HttpError(502, "FreeLLMAPI returned an unreadable response.");
  }
}

function requireApiKey() {
  if (!apiKey) {
    throw new HttpError(503, "Live AI is not configured. Set FREELLMAPI_API_KEY in the server environment.");
  }
}

async function handleApiRequest(req, res, pathname) {
  if (pathname === "/api/login" && req.method === "POST") {
    if (!accessCode) throw new HttpError(404, "Private access is not enabled.");
    const body = await readJsonBody(req);
    if (!verifyAccessCode(body?.accessCode)) {
      throw new HttpError(401, "That access code is not correct.");
    }
    for (const [sessionId, session] of sessions) {
      if (session.expiresAt <= Date.now()) sessions.delete(sessionId);
    }
    const id = randomBytes(32).toString("hex");
    sessions.set(id, { id, expiresAt: Date.now() + sessionLifetimeMs, chatRequests: [] });
    setSessionCookie(res, id);
    sendJson(res, 200, { authenticated: true });
    return;
  }

  if (pathname === "/api/logout" && req.method === "POST") {
    const session = getSession(req);
    if (session) sessions.delete(session.id);
    clearSessionCookie(res);
    sendJson(res, 200, { authenticated: false });
    return;
  }

  const session = requireSession(req);

  if (pathname === "/api/status" && req.method === "GET") {
    sendJson(res, 200, {
      configured: Boolean(apiKey),
      authenticated: true,
      accessRequired: Boolean(accessCode)
    });
    return;
  }

  if (pathname === "/api/models" && req.method === "GET") {
    requireApiKey();
    const payload = await fetchFreeLlmApi("models", {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" }
    });
    const models = Array.isArray(payload.data)
      ? payload.data
          .filter(model => typeof model?.id === "string" && model.id.length > 0)
          .map(model => ({ id: model.id, name: typeof model.name === "string" ? model.name : model.id }))
      : [];
    if (models.length === 0) {
      throw new HttpError(502, "FreeLLMAPI returned no models. Check its Keys page and model catalog.");
    }
    sendJson(res, 200, { models });
    return;
  }

  if (pathname === "/api/chat" && req.method === "POST") {
    requireApiKey();
    enforceChatLimit(session);
    const body = await readJsonBody(req);
    const { desk, model, messages } = body ?? {};
    if (!Object.hasOwn(deskInstructions, desk)) {
      throw new HttpError(400, "Choose a valid Kanicham desk.");
    }
    if (typeof model !== "string" || model.length === 0 || model.length > 160) {
      throw new HttpError(400, "Choose a model from the list.");
    }
    if (!Array.isArray(messages) || messages.length === 0 || messages.length > 12) {
      throw new HttpError(400, "Chat must contain between 1 and 12 recent messages.");
    }
    const validatedMessages = messages.map(message => {
      if (
        !message ||
        !["user", "assistant"].includes(message.role) ||
        typeof message.content !== "string" ||
        message.content.trim().length === 0 ||
        message.content.length > 6000
      ) {
        throw new HttpError(400, "Each chat message must have a valid role and non-empty text.");
      }
      return { role: message.role, content: message.content };
    });
    if (validatedMessages.at(-1).role !== "user") {
      throw new HttpError(400, "The latest chat message must be from the user.");
    }

    const payload = await fetchFreeLlmApi(
      "chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "system",
              content: `You are a Kanicham project assistant. ${deskInstructions[desk]} The project is an early concept for a practical safety companion for small-scale fishers. Distinguish assumptions from verified facts. Do not provide operational navigation, weather, or emergency-response instructions as if verified.`
            },
            ...validatedMessages
          ]
        })
      },
      90000
    );
    const reply = payload.choices?.[0]?.message?.content;
    if (typeof reply !== "string" || reply.trim().length === 0) {
      throw new HttpError(502, "FreeLLMAPI did not return a text reply.");
    }
    sendJson(res, 200, { reply });
    return;
  }

  throw new HttpError(404, "API route not found.");
}

async function handleRequest(req, res) {
  setSecurityHeaders(res);

  const requestUrl = new URL(req.url, "http://localhost");
  if (requestUrl.pathname.startsWith("/api/")) {
    if (!isSameOrigin(req)) {
      sendJson(res, 403, { error: "Cross-origin requests are not allowed." });
      return;
    }
    try {
      await handleApiRequest(req, res, requestUrl.pathname);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof HttpError ? error.message : "Kanicham could not complete the request.";
      sendJson(res, status, { error: message });
    }
    return;
  }

  if (req.method === "GET" && (requestUrl.pathname === "/" || requestUrl.pathname === "/index.html")) {
    if (accessCode && !getSession(req)) {
      sendHtml(res, 200, loginPage);
      return;
    }
    try {
      const template = await readFile(join(root, "index.html"), "utf8");
      const html = template.replace(staticAiMarker, localAiMarker);
      if (html === template) throw new Error("Local AI marker is missing.");
      sendHtml(res, 200, html);
    } catch {
      sendJson(res, 500, { error: "Could not load Kanicham's web page." });
    }
    return;
  }

  if (req.method === "GET" && requestUrl.pathname === "/favicon.ico") {
    res.writeHead(204);
    res.end();
    return;
  }

  sendJson(res, 404, { error: "Page not found." });
}

const server = createServer((req, res) => {
  void handleRequest(req, res);
});

server.listen(port, host, () => {
  console.log(`Kanicham is running at http://${host}:${port}`);
  console.log(apiKey ? "Live FreeLLMAPI support is configured." : "Live AI key is not configured yet.");
});
