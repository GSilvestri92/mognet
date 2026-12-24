// Match the choice schema of Ollama's decision endpoint.
export function decision(choice, confidence, level = 'normal', certainty = 0.9) {
  return { to: { choice, confidence }, level: { choice: level, confidence: certainty } };
}
