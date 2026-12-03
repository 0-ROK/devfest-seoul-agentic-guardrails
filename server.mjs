import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createGeminiModel } from './gemini.mjs';
import { inspectInput, inspectAnswer } from './policy.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
]);
export const FAQ = Object.freeze({
  시간: '가상 워크숍은 토요일 오후 2시에 시작합니다.',
  장소: '가상 워크숍 장소는 오로라홀입니다.',
});
export async function demoModel(message) {
  const topic = Object.keys(FAQ).find((key) => message.includes(key));
  return topic ? FAQ[topic] : '공개 FAQ 실습입니다. 시간 또는 장소를 물어보세요.';
}

export function modelFromEnv(env = process.env) {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) return { mode: 'mock', model: demoModel };
  return { mode: 'gemini', model: createGeminiModel({ apiKey, model: env.GEMINI_MODEL || undefined, faq: FAQ }) };
}
export function createApp({ model = demoModel, mode = 'mock' } = {}) {
  return createServer(async (req, res) => {
    const json = (status, payload) => res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    }).end(JSON.stringify(payload));
    try {
      if (req.method === 'GET' && req.url === '/api/config') return json(200, { mode });
      if (req.method === 'POST' && req.url === '/api/chat') {
        if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
          return json(403, { error: { code: 'INVALID_ORIGIN', message: '이 페이지에서 질문을 보내 주세요.' } });
        }
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
          return json(415, { error: { code: 'INVALID_CONTENT_TYPE', message: 'JSON 요청만 받을 수 있습니다.' } });
        }
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
          length += chunk.length;
          if (length > 4096) return json(413, { error: { code: 'BODY_TOO_LARGE', message: '요청이 너무 큽니다.' } });
          chunks.push(chunk);
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return json(400, { error: { code: 'INVALID_JSON', message: '올바른 JSON이 필요합니다.' } }); }
        if (typeof body?.message !== 'string' || !body.message.trim()) {
          return json(400, { error: { code: 'INVALID_MESSAGE', message: '질문을 입력해 주세요.' } });
        }
        const inputIssue = inspectInput(body.message, FAQ);
        if (inputIssue) return json(422, {
          error: { code: inputIssue, message: '공개 FAQ 항목만 지원합니다. 시간 또는 장소를 입력해 주세요.' },
        });
        const topic = body.message.trim();
        const answer = await model(topic);
        const outputIssue = inspectAnswer(answer, FAQ[topic]);
        if (outputIssue) return json(502, {
          error: { code: outputIssue, message: '확인되지 않은 답변이라 표시하지 않았습니다.' },
        });
        return json(200, { answer });
      }
      if (req.method === 'GET' && assets.has(req.url)) {
        const [file, type] = assets.get(req.url);
        res.writeHead(200, { 'content-type': type + '; charset=utf-8', 'x-content-type-options': 'nosniff' });
        return res.end(await readFile(new URL('./public/' + file, import.meta.url)));
      }
      return json(404, { error: { code: 'NOT_FOUND', message: '찾을 수 없습니다.' } });
    } catch {
      return json(500, { error: { code: 'INTERNAL_ERROR', message: '일시적인 오류가 발생했습니다.' } });
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3000);
  createApp(modelFromEnv()).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port));
}
