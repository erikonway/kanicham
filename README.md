# Kanicham

Kanicham is an early, visual concept prototype for a practical safety companion and rugged device for small-scale fishers. Its clickable isometric office map brings together Research, R&D, Sales, Website & Demo, Response Hub, Deployment & Support, and a Chief desk.

## Run the demo

Open `index.html` in a modern browser for the static demo. Desk conversations in this mode are illustrative sample responses, not live research or operational advice.

## Deploy the private live app on Render

The repository includes `render.yaml` for a no-dependency Node web service. The hosted app needs a separate FreeLLMAPI server reachable over HTTPS; the `127.0.0.1` address used locally cannot be reached from Render.

1. In Render, choose **New → Blueprint**, connect `erikonway/kanicham`, and select this repository.
2. Before deploying, set the three prompted environment values in Render:
   - `FREELLMAPI_BASE_URL`: the hosted FreeLLMAPI HTTPS address ending in `/v1`.
   - `FREELLMAPI_API_KEY`: the API key created by that hosted FreeLLMAPI server.
   - `KANICHAM_ACCESS_CODE`: a private random code at least 24 characters long. Keep it in a password manager and share it only with approved users.
3. Deploy the service and open its Render URL. Sign in with the access code; the page will load the available AI models.

The app keeps the API key on the server, uses an HTTP-only sign-in cookie, expires sessions after 12 hours, and limits each session to 10 AI requests per minute. Chats are kept only in the browser's memory. Add any provider-side spending limits you need as well; the app's rate limit is not a billing cap. Render's free service may go idle and take longer to answer the first request.

## Run live AI locally on Windows

The local Node server connects the page to FreeLLMAPI at `http://127.0.0.1:3001/v1`. It binds only to `127.0.0.1:3002`; no API key is stored in this repository, and no packages need to be installed. Keep FreeLLMAPI running in its own PowerShell window.

In a second PowerShell window:

```powershell
cd "C:\Users\aswin albert\Projects\kanicham"
$secureKey = Read-Host "FreeLLMAPI unified key" -AsSecureString
$env:FREELLMAPI_API_KEY = [System.Net.NetworkCredential]::new("", $secureKey).Password
try {
  node .\server.mjs
} finally {
  Remove-Item Env:FREELLMAPI_API_KEY -ErrorAction SilentlyContinue
  Remove-Variable secureKey -ErrorAction SilentlyContinue
}
```

Then open `http://127.0.0.1:3002`. The app loads available models from FreeLLMAPI. Chat history stays in browser memory and is cleared when you reload; prompts are sent to FreeLLMAPI and the provider it routes to. The static preview remains demo-only and cannot reach this laptop's local service.

To use a different local FreeLLMAPI address, set `FREELLMAPI_BASE_URL` before starting the server. It must remain a loopback URL (`localhost`, `127.0.0.1`, or `::1`).

## Prototype boundaries

- Research examples are prompts for future source-backed research; no studies or product comparisons have been independently verified in this prototype.
- The device view is a concept illustration, not an engineering specification.
- The SOS workflow is a local-only simulation with fictional device details and no GPS feed. You can step through alert receipt, operator acknowledgement, and a simulated SAR handoff; nothing is sent to a real office or rescue service.
- Weather, routes, SOS delivery, and rescue coordination are not connected to real services. Do not use this prototype for navigation or emergencies.
- The AI is a project assistant, not a verified source of legal, financial, scientific, navigation, weather, or emergency advice. Do not enter personal or sensitive information.
