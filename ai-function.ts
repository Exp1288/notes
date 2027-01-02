// Supabase Edge Function "ai". Секреты: GEMINI_API_KEY и ALLOWED_EMAIL
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
const FORMAT = 'Ответь только JSON без пояснений: {"sections":[{"title":"","cards":[{"title":"","text":"","task":false}]}]}. ' +
  "Пиши по-русски, text до 600 знаков. task=true только для заданий, где ученик присылает ответ или код. " +
  "Не давай ссылок (URL): называй книги, сайты и поисковые запросы.";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  // Доступ только вошедшему владельцу, чтобы чужие не тратили ваш ключ
  const auth = await fetch(Deno.env.get("SUPABASE_URL") + "/auth/v1/user", {
    headers: { Authorization: req.headers.get("Authorization") ?? "", apikey: req.headers.get("apikey") ?? "" },
  });
  const user = auth.ok ? await auth.json() : null;
  if (!user || user.email !== Deno.env.get("ALLOWED_EMAIL")) return reply({ error: "Нет доступа" }, 403);

  const body = await req.json();
  const skill = String(body.skill ?? "").slice(0, 100);
  let prompt = "";
  const query = String(body.query ?? "").slice(0, 150);
  if (body.action === "video") {
    const key = Deno.env.get("YOUTUBE_API_KEY");
    if (!key) return reply({ error: "Не добавлен секрет YOUTUBE_API_KEY" }, 500);
    const r = await fetch("https://www.googleapis.com/youtube/v3/search?" + new URLSearchParams(
      { part: "snippet", type: "video", maxResults: "2", safeSearch: "strict", videoEmbeddable: "true", q: query, key }));
    const d = await r.json();
    if (!r.ok) return reply({ error: d.error?.message ?? "Ошибка YouTube" }, 502);
    return reply({ items: d.items.map((x: any) => ({ id: x.id.videoId, title: x.snippet.title })) });
  }
  if (body.action === "images") {
    const r = await fetch("https://commons.wikimedia.org/w/api.php?" + new URLSearchParams(
      { action: "query", format: "json", generator: "search", gsrsearch: "filetype:bitmap " + query,
        gsrnamespace: "6", gsrlimit: "4", prop: "imageinfo", iiprop: "url", iiurlwidth: "400" }),
      { headers: { "User-Agent": "MyNotesApp/1.0 (personal project)" } });
    const d = await r.json();
    return reply({ items: Object.values(d.query?.pages ?? {}).map((p: any) =>
      ({ src: p.imageinfo[0].thumburl, page: p.imageinfo[0].descriptionurl })) });
  }
  if (body.action === "plan") {
    prompt = `Составь учебную программу по навыку «${skill}». Сделай 3–5 разделов, подходящих именно этому навыку ` +
      `(например задания по уровням, советы, инструменты или материалы, источники), по 3–5 карточек. ${FORMAT}`;
  } else if (body.action === "more") {
    prompt = `Навык «${skill}», раздел «${String(body.section).slice(0, 100)}». Добавь 3 новые карточки, не повторяя: ` +
      `${String(body.have).slice(0, 1500)}. Верни один раздел. ${FORMAT}`;
  } else if (body.action === "check") {
    prompt = `Навык «${skill}». Задание: ${String(body.task).slice(0, 1000)}\nОтвет ученика:\n${String(body.answer).slice(0, 6000)}\n` +
      "Проверь по-русски: верно ли, какие ошибки, как улучшить. Коротко, обычным текстом.";
  } else if (body.action === "quiz") {
    const level = ["лёгкий", "средний", "сложный"].includes(body.level) ? body.level : "средний";
    const kind = body.open
      ? 'практические задачи, которые ученик решает сам. Формат: {"questions":[{"q":""}]}'
      : (body.practice ? "практические задачи" : "тестовые вопросы") +
        ' с 4 вариантами ответа. Формат: {"questions":[{"q":"","options":["","","",""],"answer":0,"explain":""}]}, answer это номер верного варианта с нуля';
    prompt = `Навык «${skill}», уровень: ${level}. Составь 5 штук: ${kind}. Пиши по-русски. Ответь только JSON без пояснений.`;
  } else return reply({ error: "Неизвестное действие" }, 400);

  const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent";
  let res!: Response;
  for (let attempt = 0; attempt < 3; attempt++) { // при перегрузке модели пробуем ещё раз
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": Deno.env.get("GEMINI_API_KEY")! },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }] }),
    });
    if (res.status !== 503) break;
    await new Promise((done) => setTimeout(done, 2000 * (attempt + 1)));
  }
  const data = await res.json();
  if (res.status === 429) return reply({ error: "Бесплатный лимит исчерпан, попробуйте позже." }, 429);
  if (!res.ok) return reply({ error: data.error?.message ?? "Ошибка ИИ" }, 502);
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  return reply({ text: parts.map((p: any) => p.text ?? "").join("") });
});
