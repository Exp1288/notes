/* Навыки: ИИ составляет разделы с карточками и проверяет ответы */
(function () {
    "use strict";
    const root = $("view-skills");
    let openId = null, tab = 0, busy = false, message = "";
    const answers = {}, feedback = {};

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
            tab = 0;
            touch(s); save();
        });
    }

    function drawList() {
        root.append(button("＋ Новый навык", function () {
            const name = (prompt("Чему хотите научиться? Например: изучение Java") || "").trim().slice(0, 100);
            if (!name) return;
            const s = { id: crypto.randomUUID(), name: name, sections: [], updatedAt: Date.now(), deleted: false, dirty: true };
            db.skills.push(s); save();
            openId = s.id; tab = 0;
            generate(s);
        }));
        const grid = el("div", "projects-grid");
        db.skills.filter(function (s) { return !s.deleted; }).forEach(function (s) {
            grid.append(button("🎓 " + s.name, function () { openId = s.id; tab = 0; message = ""; draw(); }, "project-card"));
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

        const tabs = el("div", "tabs");
        s.sections.forEach(function (sec, i) {
            tabs.append(button(sec.title, function () { tab = i; draw(); }, i === tab ? "tab active" : "tab"));
        });
        root.append(tabs);

        const sec = s.sections[tab];
        if (!sec) return;
        sec.cards.forEach(function (c) {
            const card = el("div", "skill-card");
            card.append(el("strong", "", c.title), el("div", "skill-text", c.text));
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

    window.renderSkills = function () {
        const a = document.activeElement;
        if (a && root.contains(a) && a.tagName === "TEXTAREA") return;
        draw();
    };
    document.querySelector('[data-view="skills"]').addEventListener("click", function () { openId = null; message = ""; draw(); });
})();
