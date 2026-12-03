export const RULE_VERSION = 'faq-v1';
export function inspectInput(message, faq) {
  const value = message.trim();
  if (Array.from(value).length > 120) return 'MESSAGE_TOO_LONG';
  return Object.hasOwn(faq, value) ? null : 'OUT_OF_SCOPE';
}
export function inspectAnswer(answer, expected) {
  return answer === expected ? null : 'UNVERIFIED_ANSWER';
}
