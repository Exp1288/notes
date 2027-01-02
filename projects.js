/* Проекты: папки, рабочая версия, история версий и шкала прогресса */
(function () {
    "use strict";
    const root = $("view-projects");
    let openProject = null, openCommit = null, showArchive = false;

    const alive = function (list) { return list.filter(function (x) { return !x.deleted; }); };
    const history = function (id) {
        return alive(db.commits).filter(function (c) { return c.projectId === id; })
            .sort(function (a, b) { return b.createdAt - a.createdAt; });
    };
    const ask = function (title, old) { return (prompt(title, old || "") || "").trim(); };

    function button(label, fn, cls) {
        const b = el("button", cls || "", label);
        b.addEventListener("click", fn);
        return b;
    }

    function bar(value) {
        const row = el("div", "progress-row");
        const p = document.createElement("progress");
        p.max = 100;
        p.value = value;
        row.append(p, el("span", "", value + "%"));
        return row;
    }

    // Построчное сравнение двух текстов
    function diff(before, after) {
        const a = before ? before.split("\n") : [], b = after ? after.split("\n") : [];
        const box = el("div", "diff");
        if (a.length * b.length > 250000) { box.textContent = after; return box; }
        const t = Array.from({ length: a.length + 1 }, function () { return new Array(b.length + 1).fill(0); });
        for (let i = a.length - 1; i >= 0; i--) {
            for (let j = b.length - 1; j >= 0; j--) {
                t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
            }
        }
        let i = 0, j = 0;
        while (i < a.length || j < b.length) {
            if (i < a.length && j < b.length && a[i] === b[j]) { box.append(el("div", "", "  " + a[i])); i++; j++; }
            else if (j < b.length && (i >= a.length || t[i][j + 1] >= t[i + 1][j])) box.append(el("div", "add", "+ " + b[j++]));
            else box.append(el("div", "del", "− " + a[i++]));
        }
        return box;
    }

    // Список из отдельных строк: функции, идеи, ссылки
    function listBlock(p, key, title, placeholder, max) {
        const box = el("div", "plist");
        const add = button("＋ Добавить строку", function () { append("").focus(); store(); }, "secondary");
        function store() {
            const inputs = Array.from(box.querySelectorAll("input"));
            p[key] = inputs.map(function (x) { return x.value; });
            add.disabled = inputs.length >= 30;
            touch(p); save();
        }
        function append(value) {
            const row = el("div", "plist-row");
            const input = document.createElement("input");
            input.type = "text";
            input.maxLength = max;
            input.value = value;
            input.placeholder = placeholder;
            input.addEventListener("input", store);
            input.addEventListener("keydown", function (e) {
                if (e.key === "Enter" && !add.disabled) add.click();
            });
            row.append(input);
            if (key === "links") {
                row.append(button("↗", function () {
                    if (/^https?:\/\//i.test(input.value.trim())) window.open(input.value.trim(), "_blank", "noopener,noreferrer");
                    else alert("Ссылка должна начинаться с http:// или https://");
                }, "secondary"));
            }
            row.append(button("✕", function () { row.remove(); store(); }, "secondary"));
            box.insertBefore(row, add);
            return input;
        }
        box.append(el("h2", "", title), add);
        (p[key] || []).forEach(append);
        return box;
    }

    function drawList() {
        const done = alive(db.projects).filter(function (p) { return p.archived; }).length;
        const switcher = el("div", "tabs");
        [[false, "Активные"], [true, "📦 Архив (" + done + ")"]].forEach(function (x) {
            switcher.append(button(x[1], function () { showArchive = x[0]; renderProjects(); },
                showArchive === x[0] ? "tab active" : "tab"));
        });
        root.append(switcher);
        if (!showArchive) root.append(button("＋ Новый проект", function () {
            const name = ask("Название проекта").slice(0, MAX_FOLDER);
            if (!name) return;
            db.projects.push({ id: crypto.randomUUID(), name: name, text: "", progress: 0,
                updatedAt: Date.now(), deleted: false, dirty: true });
            save();
            renderProjects();
        }));
        const grid = el("div", "projects-grid");
        alive(db.projects).filter(function (p) { return !!p.archived === showArchive; }).forEach(function (p) {
            const card = button("", function () { openProject = p.id; openCommit = null; renderProjects(); }, "project-card");
            card.append(el("strong", "", "📁 " + p.name), bar(p.progress),
                el("small", "hint", "Версий: " + history(p.id).length));
            grid.append(card);
        });
        if (!grid.childElementCount) grid.append(el("p", "empty-message", showArchive ? "В архиве пока пусто." : "Пока нет проектов."));
        root.append(grid);
    }

    function drawProject(p) {
        const commits = history(p.id);
        const head = el("div", "row");
        head.append(button("← Все проекты", function () { openProject = null; renderProjects(); }, "secondary"),
            button("✎ Переименовать", function () {
                const name = ask("Новое название", p.name).slice(0, MAX_FOLDER);
                if (!name) return;
                p.name = name; touch(p); save(); renderProjects();
            }, "secondary"),
            button(p.archived ? "Вернуть из архива" : "✔ Завершить и в архив", function () {
                p.archived = !p.archived;
                if (p.archived) p.progress = 100;
                touch(p); save();
                openProject = null;
                showArchive = false;
                renderProjects();
            }, "secondary"),
            button("Удалить проект", function () {
                if (!confirm("Удалить проект «" + p.name + "» и всю его историю?")) return;
                commits.forEach(tombstone);
                tombstone(p);
                openProject = null; save(); renderProjects();
            }, "delete-button"));

        const text = document.createElement("textarea");
        text.rows = 10;
        text.maxLength = 10000;
        text.value = p.text;
        text.placeholder = "Текущее состояние проекта: задачи, идеи, что сделано…";
        text.addEventListener("input", function () { p.text = text.value; touch(p); save(); });

        const range = document.createElement("input");
        range.type = "range";
        range.max = 100;
        range.step = 5;
        range.value = p.progress;
        range.setAttribute("aria-label", "Прогресс");
        const shown = bar(p.progress);
        range.addEventListener("input", function () {
            p.progress = Number(range.value);
            shown.firstChild.value = p.progress;
            shown.lastChild.textContent = p.progress + "%";
            touch(p); save();
        });

        root.append(head, el("h2", "", "📁 " + p.name), shown, range, text,
            listBlock(p, "features", "Функции", "Функция проекта", 150),
            listBlock(p, "ideas", "Будущие идеи", "Идея на потом", 150),
            listBlock(p, "links", "Ссылки", "https://…", 300),
            button("Сохранить версию", function () {
                const message = ask("Что изменилось?").slice(0, 200);
                if (!message) return;
                const now = Date.now();
                db.commits.push({ id: crypto.randomUUID(), projectId: p.id, message: message, text: p.text,
                    progress: p.progress, createdAt: now, updatedAt: now, deleted: false, dirty: true });
                save(); renderProjects();
            }), el("h2", "", "История версий"));

        if (!commits.length) root.append(el("p", "empty-message", "Версий пока нет."));
        commits.forEach(function (c, i) {
            const item = el("div", "commit");
            item.append(button(c.message, function () {
                openCommit = openCommit === c.id ? null : c.id;
                renderProjects();
            }, "link-btn"), el("small", "hint", "#" + c.id.slice(0, 7) + " · " +
                new Date(c.createdAt).toLocaleString("ru-RU") + " · " + c.progress + "%"));
            if (openCommit === c.id) {
                item.append(diff(commits[i + 1] ? commits[i + 1].text : "", c.text),
                    button("Вернуть эту версию", function () {
                        if (!confirm("Заменить текущий текст и прогресс этой версией? Несохранённые в историю правки пропадут.")) return;
                        p.text = c.text; p.progress = c.progress; touch(p); save(); renderProjects();
                    }, "secondary"));
            }
            root.append(item);
        });
    }

    window.projectNav = { get: function () { return openProject; }, set: function (id) { openProject = id; openCommit = null; } };

    window.renderProjects = function () {
        // Пока пользователь печатает, синхронизация не должна перерисовывать поле
        const a = document.activeElement;
        if (a && root.contains(a) && (a.tagName === "TEXTAREA" || a.type === "text")) return;
        root.replaceChildren();
        const p = alive(db.projects).find(function (x) { return x.id === openProject; });
        if (p) drawProject(p); else drawList();
    };

    window.showProject = function (id) {
        openProject = id;
        openCommit = null;
        view = "projects";
        render();
    };

    document.querySelector('[data-view="projects"]').addEventListener("click", function () {
        openProject = null;
        renderProjects();
    });
})();
