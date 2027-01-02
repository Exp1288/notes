/* Кнопки мыши «Назад» и «Вперёд»: запоминаем путь по сайту в истории браузера */
(function () {
    "use strict";
    const here = function () {
        return { view: view, note: openId, project: projectNav.get(), skill: skillNav.get(),
            canvas: typeof canvasId === "undefined" ? null : canvasId };
    };
    // Сравниваем только то, что видно на текущей вкладке
    const key = function (s) {
        const part = { editor: s.note, projects: s.project, skills: s.skill, canvas: s.canvas }[s.view];
        return s.view + ":" + (part || "");
    };

    let last = here();
    history.replaceState(last, "");

    function record() {
        setTimeout(function () {
            const now = here();
            if (key(now) === key(last)) history.replaceState(now, "");
            else history.pushState(now, "");
            last = now;
        }, 0);
    }
    document.addEventListener("click", record);
    document.addEventListener("change", record);

    window.addEventListener("popstate", function (e) {
        const s = e.state;
        if (!s) return;
        if (document.activeElement) document.activeElement.blur(); // иначе поле ввода не перерисуется
        view = s.view;
        openId = s.note;
        projectNav.set(s.project);
        skillNav.set(s.skill);
        if (typeof canvasId !== "undefined") canvasId = s.canvas;
        last = s;
        render();
    });
})();
