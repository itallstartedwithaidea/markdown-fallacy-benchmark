// scripts/models.mjs — LLM API callers with retry and rate limiting
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// Load .env if present
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf-8').split('\n');
  for (const line of lines) {
    const [key, ...vals] = line.split('=');
    if (key && !key.startsWith('#')) process.env[key.trim()] = vals.join('=').trim();
  }
}

export const DELAY_MS = 500; // Increase if hitting rate limits
const MAX_RETRIES = 3;

async function fetchWithRetry(url, options, retries = MAX_RETRIES) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, options);
      if ((res.status === 429 || res.status >= 500) && i < retries - 1) {
        const wait = Math.pow(2, i + 1) * 1000;
        console.log(`  HTTP ${res.status}. Waiting ${wait}ms...`);
        await new Promise(r => setTimeout(r, wait));
        continue;
      }
      return res;
    } catch (e) {
      if (i === retries - 1) throw e;
      await new Promise(r => setTimeout(r, 2000));
    }
  }
}

// Override a model with CLAUDE_MODEL, OPENAI_MODEL or GEMINI_MODEL in .env.
// Earlier versions of this repo used claude-sonnet-4-20250514, gpt-4o and
// gemini-2.0-flash. The first and last are no longer served by their APIs.
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-6.2-sol";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
const MAX_TOKENS = 8000; // newer models think before they answer

// An API error must stop the run. Scored as an answer, it would count as a zero.
async function readReply(res, model, getText) {
  const d = await res.json();
  if (!res.ok) throw new Error(`${model}: HTTP ${res.status} ${d.error?.message || JSON.stringify(d)}`);
  const text = getText(d);
  if (!text) throw new Error(`${model}: no text in the reply: ${JSON.stringify(d).slice(0, 300)}`);
  return text;
}

const MODELS = {
  claude: {
    name: CLAUDE_MODEL,
    call: async (sys, prompt) => {
      const res = await fetchWithRetry("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: MAX_TOKENS, system: sys, messages: [{ role: "user", content: prompt }] }),
      });
      return readReply(res, CLAUDE_MODEL, d => d.content?.map(c => c.text || "").join(""));
    }
  },
  openai: {
    name: OPENAI_MODEL,
    call: async (sys, prompt) => {
      const res = await fetchWithRetry("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${process.env.OPENAI_API_KEY}` },
        body: JSON.stringify({ model: OPENAI_MODEL, max_completion_tokens: MAX_TOKENS, messages: [{ role: "system", content: sys }, { role: "user", content: prompt }] }),
      });
      return readReply(res, OPENAI_MODEL, d => d.choices?.[0]?.message?.content);
    }
  },
  gemini: {
    name: GEMINI_MODEL,
    call: async (sys, prompt) => {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${process.env.GOOGLE_API_KEY}`;
      const res = await fetchWithRetry(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ system_instruction: { parts: [{ text: sys }] }, contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: MAX_TOKENS } }),
      });
      return readReply(res, GEMINI_MODEL, d => d.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text || "").join(""));
    }
  },
};

export function getAvailableModels() {
  const available = [];
  if (process.env.ANTHROPIC_API_KEY) available.push("claude");
  if (process.env.OPENAI_API_KEY) available.push("openai");
  if (process.env.GOOGLE_API_KEY) available.push("gemini");
  return available;
}

export async function callModel(modelKey, systemPrompt, userPrompt) {
  return MODELS[modelKey].call(systemPrompt, userPrompt);
}

export function getModelName(modelKey) {
  return MODELS[modelKey]?.name || modelKey;
}

export const SYSTEM_PROMPT = "You are a senior Google Ads strategist analyzing a multi-account portfolio. Answer based ONLY on the provided context. Be specific: cite exact numbers, campaign names, account names, and relationships. If the context does not contain enough information to answer fully, explicitly state what is missing.";
