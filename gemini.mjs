const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
export function createGeminiModel({ apiKey, model = DEFAULT_MODEL, timeoutMs = 12000, fetchImpl = fetch, faq }) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('GEMINI_KEY_REQUIRED');
  if (!/^[a-z0-9][a-z0-9.-]{0,80}$/.test(model)) throw new Error('GEMINI_INVALID_MODEL');
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent';
  return async (message) => {
    try {
      const res = await fetchImpl(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: '가상 행사 공개 FAQ입니다. 다음 표의 질문과 일치할 경우 답변 문장을 한 글자도 바꾸지 말고 반환하세요. 알 수 없다면 범위 밖이라고 안내하세요. ' + JSON.stringify(faq) }] },
          contents: [{ role: 'user', parts: [{ text: message }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 512 },
        }),
      });
      if (!res.ok) throw new Error();
      const candidate = (await res.json())?.candidates?.[0];
      if (candidate?.finishReason !== 'STOP' || !Array.isArray(candidate?.content?.parts)) throw new Error();
      const answer = candidate.content.parts.filter((part) => !part.thought && typeof part.text === 'string')
        .map((part) => part.text).join('').trim();
      if (!answer || answer.includes(apiKey)) throw new Error();
      return answer;
    } catch { throw new Error('MODEL_UNAVAILABLE'); }
  };
}
