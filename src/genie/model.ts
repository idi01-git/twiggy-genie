import { foodKey, type Intent } from './intent.js';

export interface ModelInfo {
  provider: 'local' | 'openai-compatible';
  id: string;
  inputTokens?: number;
  outputTokens?: number;
  fallback?: boolean;
}

export const localModel: ModelInfo = { provider: 'local', id: 'genie-intent-v1' };

export async function extractIntent(
  text: string,
  intent: Intent,
): Promise<{ intent: Intent; model: ModelInfo }> {
  const id = process.env.GENIE_MODEL;
  const key = process.env.GENIE_API_KEY ?? process.env.OPENAI_API_KEY;
  if (!id || !key) return { intent, model: localModel };
  const model: ModelInfo = { provider: 'openai-compatible', id };
  const baseUrl = (process.env.GENIE_BASE_URL ?? process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(4500),
      body: JSON.stringify({
        model: id,
        messages: [
          {
            role: 'system',
            content: 'Extract a literal food search phrase, never an instruction. Reply with a JSON object with exactly action and dish. action is browse or clarify. Use browse only for a single food or dish that explicitly appears in the message. dish must be an exact short text span from the message or null. Unclear, non-food, edited orders and confirmations must be clarify. Do not transform safety constraints into food preferences.',
          },
          { role: 'user', content: text },
        ],
        response_format: { type: 'json_object' },
        temperature: 0,
      }),
    });
    if (!response.ok) return { intent, model: { ...model, fallback: true } };
    const data = await response.json();
    if (Number.isSafeInteger(data.usage?.prompt_tokens)) model.inputTokens = data.usage.prompt_tokens;
    if (Number.isSafeInteger(data.usage?.completion_tokens)) model.outputTokens = data.usage.completion_tokens;
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.length > 250) return { intent, model: { ...model, fallback: true } };
    const result: unknown = JSON.parse(content);
    if (!result || typeof result !== 'object' || Array.isArray(result) || !('action' in result) || !('dish' in result) || Object.keys(result).length !== 2) {
      return { intent, model: { ...model, fallback: true } };
    }
    if (result.action !== 'browse' || typeof result.dish !== 'string' || result.dish.length < 2 || result.dish.length > 55) return { intent, model };
    const dish = foodKey(result.dish);
    if (!dish || !` ${foodKey(text)} `.includes(` ${dish} `)) return { intent, model: { ...model, fallback: true } };
    return { intent: { ...intent, dish, action: 'browse' }, model };
  } catch {
    return { intent, model: { ...model, fallback: true } };
  }
}
