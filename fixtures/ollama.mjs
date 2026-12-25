import { decision } from './decision.mjs';

globalThis.fetch = async (url) => {
  if (String(url).endsWith('/api/chat')) {
    if (process.env.FAKE_LATE) await new Promise((resolve) => setTimeout(resolve, 5000));
    if (process.env.FAKE_FAIL) throw new Error('ollama is off');
    return { ok: true, json: async () => ({ message: { role: 'assistant', content: 'local answer' } }) };
  }
  if (!process.env.FAKE_CHOICE) throw new Error('no decision model');
  const answers = decision(process.env.FAKE_CHOICE, Number(process.env.FAKE_SURE ?? 0.9), process.env.FAKE_LEVEL);
  if (process.env.FAKE_FRESH) answers.fresh = { noul: Number(process.env.FAKE_FRESH) };
  return { ok: true, json: async () => ({ answers }) };
};
