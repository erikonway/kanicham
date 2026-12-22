import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.KANICHAM_PORT ?? 3002);
const apiKey = process.env.FREELLMAPI_API_KEY?.trim();
const apiBaseUrl = new URL(process.env.FREELLMAPI_BASE_URL ?? "http://127.0.0.1:3001/v1");
const maxBodyBytes = 32 * 1024;
const staticAiMarker = '<meta name="kanicham-local-ai" content="demo">';
const localAiMarker = '<meta name="kanicham-local-ai" content="local">';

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
  throw new Error("KANICHAM_PORT must be a port number between 1024 and 65535.");
}

if (
  !["http:", "https:"].includes(apiBaseUrl.protocol) ||
  !["127.0.0.1", "localhost", "[::1]", "::1"].includes(apiBaseUrl.hostname) ||
  apiBaseUrl.username ||
  apiBaseUrl.password ||
  apiBaseUrl.search ||
  apiBaseUrl.hash
) {
  throw new Error("FREELLMAPI_BASE_URL must point to a local FreeLLMAPI server.");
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

function isTrustedRequest(req) {
  const host = req.headers.host;
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  if (!allowedHosts.has(host)) return false;
  const origin = req.headers.origin;
  return !origin || origin === `http://${host}`;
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
    throw new HttpError(502, "Cannot reach FreeLLMAPI. Check that it is running on your laptop.");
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
    throw new HttpError(503, "Live AI is not configured. Set FREELLMAPI_API_KEY in PowerShell and restart Kanicham.");
  }
}

async function handleApiRequest(req, res, pathname) {
  if (pathname === "/api/status" && req.method === "GET") {
    sendJson(res, 200, { configured: Boolean(apiKey) });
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

  if (!isTrustedRequest(req)) {
    sendJson(res, 403, { error: "Kanicham's local server only accepts requests from this computer." });
    return;
  }

  const requestUrl = new URL(req.url, `http://${req.headers.host}`);
  if (requestUrl.pathname.startsWith("/api/")) {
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
    try {
      const template = await readFile(join(root, "index.html"), "utf8");
      const html = template.replace(staticAiMarker, localAiMarker);
      if (html === template) throw new Error("Local AI marker is missing.");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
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

server.listen(port, "127.0.0.1", () => {
  console.log(`Kanicham is running at http://127.0.0.1:${port}`);
  console.log(apiKey ? "Live FreeLLMAPI support is configured." : "Live AI key is not configured yet.");
});
