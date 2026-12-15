/**
 * DEV ONLY. A stand-in for the Anthropic Messages API so you can try the whole pipeline without a key
 * (it is a keyword script, not a model). Use:
 *   node dev/mock-anthropic.mjs                      (listens on :9099)
 *   ANTHROPIC_API_KEY=x ANTHROPIC_BASE_URL=http://localhost:9099 node index.mjs
 */
import http from "node:http";
import { fileURLToPath } from "node:url";

/** handler(requestBody, callNumber) -> array of findings. Returned as a tool_use block like the real API. */
export function createMock(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      seen.push({ headers: req.headers, body });
      const findings = handler(body, seen.length);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg_mock", type: "message", role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: `toolu_${seen.length}`, name: "record_findings", input: { findings } }] }));
    });
  });
  return { server, seen };
}

/** Tiny keyword "model": understands a few phrases, and deliberately hallucinates one quote on the first round of each request. */
export function keywordModel(body) {
  const user = body.messages[0].content;
  const text = user.slice(user.indexOf("<client_message>") + 16, user.indexOf("</client_message>")).trim();
  const out = [];
  if (/premium feel/i.test(text)) out.push({ field_id: "look", polarity: "want", value: "Premium feel", quote: "premium feel" });
  if (/logo (?:in|on) the corner/i.test(text)) out.push({ field_id: "other", polarity: "want", value: "Logo in the corner", quote: text.match(/logo (?:in|on) the corner/i)[0] });
  if (body.messages.length === 1 && out.length) out.push({ field_id: "features", polarity: "want", value: "Chatbot", quote: "add a chatbot" }); // not in the text: must be rejected
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { server } = createMock(keywordModel);
  server.listen(Number(process.env.PORT) || 9099, () => console.log("mock Anthropic API on :9099 (dev only)"));
}
