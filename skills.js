/* Навыки: ИИ составляет разделы с карточками и проверяет ответы */
(function () {
    "use strict";
    const root = $("view-skills");
    let openId = null, tab = -1, shownTab = -1, busy = false, message = "";
    const answers = {}, feedback = {};
    let mode = "", level = "средний", open = false, quiz = null;

    function select(value, options, change) {
        const s = document.createElement("select");
        s.disabled = busy;
        options.forEach(function (o) { s.add(new Option(o[1], o[0])); });
        s.value = value;
        s.addEventListener("change", function () { change(s.value); });
        return s;
    }

    function textBox(value, rows, max, placeholder, change) {
        const t = document.createElement("textarea");
        t.rows = rows;
        t.maxLength = max;
        t.value = value;
        t.placeholder = placeholder;
        t.addEventListener("input", function () { change(t.value); });
        return t;
    }

    // Поиск по теме карточки: такие ссылки всегда открываются, в отличие от придуманных ИИ
    function searchLinks(topic) {
        const row = el("div", "row search-links");
        [["▶ Видео на YouTube", "https://www.youtube.com/results?search_query="],
            ["🖼 Картинки", "https://www.google.com/search?tbm=isch&q="]].forEach(function (x) {
            const a = el("a", "", x[0]);
            a.href = x[1] + encodeURIComponent(topic);
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            row.append(a);
        });
        return row;
    }

    // Видео и картинки прямо в карточке. Найденное помним, пока страница открыта
    const media = {};
    function mediaBlock(key, topic) {
        const box = el("div", "media");
        const row = el("div", "row");
        const found = media[key] || (media[key] = {});
        [["video", "▶ Показать видео"], ["images", "🖼 Показать картинки"]].forEach(function (x) {
            row.append(button(x[1], function () {
                run(async function () {
                    if (!sb || !user) throw new Error("Сначала войдите в аккаунт.");
                    const res = await sb.functions.invoke("ai", { body: { action: x[0], query: topic } });
                    if (res.error || !res.data.items) throw new Error("Не удалось найти. Проверьте, обновлена ли функция и добавлен ли ключ YouTube.");
                    if (!res.data.items.length) throw new Error("Ничего не нашлось, попробуйте кнопки поиска ниже.");
                    found[x[0]] = res.data.items;
                });
            }, "secondary"));
        });
        box.append(row);
        (found.video || []).forEach(function (v) {
            if (!/^[\w-]{11}$/.test(v.id)) return;
            const frame = document.createElement("iframe");
            frame.referrerPolicy = "strict-origin-when-cross-origin"; // без этого YouTube не запускает ролик
            frame.src = "https://www.youtube-nocookie.com/embed/" + v.id;
            frame.title = v.title;
            frame.allow = "encrypted-media; fullscreen; picture-in-picture";
            frame.allowFullscreen = true;
            box.append(frame);
        });
        const pics = el("div", "media-pics");
        (found.images || []).forEach(function (p) {
            const a = el("a");
            a.href = p.page;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            const img = document.createElement("img");
            img.src = p.src;
            img.alt = "";
            a.append(img);
            pics.append(a);
        });
        box.append(pics);
        return box;
    }

    // Свои записи по навыку: отдельные строки
    function drawNotes(s) {
        if (!s.notes) s.notes = [];
        s.notes.forEach(function (value, i) {
            const row = el("div", "plist-row");
            row.append(textBox(value, 2, 300, "Что узнал", function (v) { s.notes[i] = v; touch(s); save(); }),
                button("✕", function () { s.notes.splice(i, 1); touch(s); save(); draw(); }, "secondary"));
            root.append(row);
        });
        if (s.notes.length < 20) {
            root.append(button("＋ Добавить строку", function () { s.notes.push(""); touch(s); save(); draw(); }, "secondary"));
        }
    }

    // Тест и практические задачи
    function drawQuiz(s) {
        const practice = mode === "task";
        const controls = el("div", "row quiz-controls");
        controls.append(select(level, [["лёгкий", "Лёгкий"], ["средний", "Средний"], ["сложный", "Сложный"]], function (v) { level = v; }));
        if (practice) {
            controls.append(select(open ? "open" : "choice", [["choice", "С вариантами ответа"], ["open", "Отвечаю сам"]],
                function (v) { open = v === "open"; }));
        }
        controls.append(button(practice ? "Получить задачи" : "Получить тест", function () {
            const self = practice && open;
            run(async function () {
                const text = await ask({ action: "quiz", skill: s.name, level: level, practice: practice, open: self });
                const list = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)).questions;
                const good = (Array.isArray(list) ? list : []).filter(function (x) {
                    return x && x.q && (self || (Array.isArray(x.options) && x.options[x.answer] !== undefined));
                });
                if (!good.length) throw new Error("ИИ вернул пустой ответ, попробуйте ещё раз.");
                quiz = { skill: s.id, mode: mode, self: self, list: good };
            });
        }));
        root.append(controls);
        if (!quiz || quiz.skill !== s.id || quiz.mode !== mode) return;

        quiz.list.forEach(function (q, n) {
            const card = el("div", "skill-card");
            card.append(el("strong", "", (n + 1) + ". " + q.q));
            if (quiz.self) {
                card.append(textBox(q.mine || "", 4, 6000, "Ваш ответ", function (v) { q.mine = v; }),
                    button("Проверить", function () {
                        if (!String(q.mine || "").trim()) return;
                        run(async function () {
                            q.result = await ask({ action: "check", skill: s.name, task: q.q, answer: q.mine });
                        });
                    }));
                if (q.result) card.append(el("div", "skill-text feedback", q.result));
            } else {
                q.options.forEach(function (option, i) {
                    const state = q.picked === undefined ? "" : i === q.answer ? " right" : i === q.picked ? " wrong" : "";
                    card.append(button(String(option), function () {
                        if (q.picked === undefined) { q.picked = i; draw(); }
                    }, "secondary option" + state));
                });
                if (q.picked !== undefined && q.explain) card.append(el("div", "skill-text feedback", q.explain));
            }
            root.append(card);
        });
        if (!quiz.self && quiz.list.every(function (q) { return q.picked !== undefined; })) {
            const right = quiz.list.filter(function (q) { return q.picked === q.answer; }).length;
            root.append(el("h2", "", "Верно: " + right + " из " + quiz.list.length));
        }
    }

    function button(label, fn, cls) {
        const b = el("button", cls || "", label);
        b.disabled = busy;
        b.addEventListener("click", fn);
        return b;
    }

    async function ask(body) {
        if (!sb || !user) throw new Error("Сначала войдите в аккаунт (настройки слева).");
        const res = await sb.functions.invoke("ai", { body: body });
        if (res.error) {
            const info = await (res.error.context && res.error.context.json ? res.error.context.json().catch(function () {}) : null);
            throw new Error((info && info.error) || "Функция ИИ недоступна. Проверьте, что она создана в Supabase.");
        }
        return res.data.text;
    }

    function parse(text) {
        const data = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
        const sections = cleanData("skill", data).sections;
        if (!sections.length) throw new Error("ИИ вернул пустой ответ, попробуйте ещё раз.");
        return sections;
    }

    async function run(job) {
        busy = true;
        message = "ИИ думает…";
        draw();
        try { await job(); message = ""; }
        catch (e) { message = e instanceof SyntaxError ? "ИИ ответил не в том формате, попробуйте ещё раз." : e.message; }
        busy = false;
        draw();
    }

    function generate(s) {
        run(async function () {
            s.sections = parse(await ask({ action: "plan", skill: s.name }));
            tab = -1;
            touch(s); save();
        });
    }

    function drawList() {
        root.append(button("＋ Новый навык", function () {
            const name = (prompt("Чему хотите научиться? Например: изучение Java") || "").trim().slice(0, 100);
            if (!name) return;
            const s = { id: crypto.randomUUID(), name: name, sections: [], updatedAt: Date.now(), deleted: false, dirty: true };
            db.skills.push(s); save();
            openId = s.id; tab = -1;
            generate(s);
        }));
        const grid = el("div", "projects-grid");
        db.skills.filter(function (s) { return !s.deleted; }).forEach(function (s) {
            grid.append(button("🎓 " + s.name, function () { openId = s.id; tab = -1; message = ""; draw(); }, "project-card"));
        });
        root.append(grid);
    }

    function drawSkill(s) {
        const head = el("div", "row");
        head.append(button("← Все навыки", function () { openId = null; message = ""; draw(); }, "secondary"),
            button(s.sections.length ? "Составить заново" : "Составить программу", function () {
                if (!s.sections.length || confirm("Заменить все карточки новыми?")) generate(s);
            }, "secondary"),
            button("Удалить навык", function () {
                if (!confirm("Удалить навык «" + s.name + "»?")) return;
                tombstone(s); save(); openId = null; draw();
            }, "delete-button"));
        root.append(head, el("h2", "", "🎓 " + s.name));

        const tools = el("div", "tabs");
        [["", "📚 Программа"], ["test", "📝 Тест"], ["task", "🛠 Задачи"], ["notes", "🗒 Мои записи"]].forEach(function (x) {
            tools.append(button(x[1], function () { mode = x[0]; message = ""; draw(); }, mode === x[0] ? "tab active" : "tab"));
        });
        root.append(tools);
        if (mode === "notes") { drawNotes(s); return; }
        if (mode) { drawQuiz(s); return; }

        const tiles = el("div", "tiles");
        s.sections.forEach(function (sec, i) {
            const tile = button("", function () { tab = tab === i ? -1 : i; draw(); }, i === tab ? "tile on" : "tile");
            tile.setAttribute("aria-expanded", String(i === tab));
            tile.append(el("strong", "", sec.title), el("small", "", "Карточек: " + sec.cards.length));
            tiles.append(tile);
        });
        root.append(tiles);

        const sec = s.sections[tab];
        if (!sec) { shownTab = -1; return; }
        const fresh = shownTab !== tab; // анимация только при открытии таблички
        shownTab = tab;
        sec.cards.forEach(function (c, n) {
            const card = el("div", fresh ? "skill-card appear d" + n : "skill-card");
            card.append(el("strong", "", c.title), el("div", "skill-text", c.text),
                mediaBlock(s.id + c.title, s.name + " " + c.title), searchLinks(s.name + " " + c.title));
            if (c.task) {
                const key = s.id + c.title;
                const input = document.createElement("textarea");
                input.rows = 5;
                input.maxLength = 6000;
                input.placeholder = "Ваш ответ или код";
                input.value = answers[key] || "";
                input.addEventListener("input", function () { answers[key] = input.value; });
                card.append(input, button("Проверить", function () {
                    if (!input.value.trim()) return;
                    run(async function () {
                        feedback[key] = await ask({ action: "check", skill: s.name, task: c.title + ". " + c.text, answer: input.value });
                    });
                }));
                if (feedback[key]) card.append(el("div", "skill-text feedback", feedback[key]));
            }
            root.append(card);
        });
        root.append(button("Ещё карточки", function () {
            run(async function () {
                const more = parse(await ask({ action: "more", skill: s.name, section: sec.title,
                    have: sec.cards.map(function (c) { return c.title; }).join("; ") }));
                sec.cards = more[0].cards.concat(sec.cards).slice(0, 6);
                touch(s); save();
            });
        }, "secondary"));
    }

    function draw() {
        root.replaceChildren();
        const s = db.skills.find(function (x) { return x.id === openId && !x.deleted; });
        if (s) drawSkill(s); else drawList();
        if (message) root.insertBefore(el("p", "hint", message), root.children[1] || null);
    }

    window.skillNav = { get: function () { return openId; }, set: function (id) { openId = id; tab = -1; message = ""; } };

    window.renderSkills = function () {
        const a = document.activeElement;
        if (a && root.contains(a) && a.tagName === "TEXTAREA") return;
        draw();
    };
    document.querySelector('[data-view="skills"]').addEventListener("click", function () { openId = null; message = ""; draw(); });
})();
