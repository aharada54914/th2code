(() => {
  function importLocalPreferences(data) {
    const entries = Object.entries(validatePreferences(data));
    const added = [];
    try {
      for (const [key, value] of entries) {
        if (localStorage.getItem(key) !== null) continue;
        localStorage.setItem(key, value);
        added.push(key);
        if (localStorage.getItem(key) !== value) throw Error("保存に失敗しました");
      }
    } catch (error) {
      for (const key of added) localStorage.removeItem(key);
      throw error;
    }
    return added.length;
  }

  // Import before React reads storage. Show the result once the body is ready,
  // outside #root so a render or startup error cannot replace it.
  function importAndNotify(raw) {
    let result;
    try {
      const count = importLocalPreferences(JSON.parse(raw));
      result = "設定の取り込みが完了しました。追加 " + count + " 件。既存の項目は保持しました。";
    } catch {
      result = "設定を取り込めませんでした。移行ファイルと空き容量を確認してください。";
    }
    function show() {
      const dialog = document.createElement("dialog");
      const title = document.createElement("h2");
      const message = document.createElement("p");
      const close = document.createElement("button");
      title.id = "th2-import-title";
      title.textContent = "設定の取り込み";
      message.id = "th2-import-result";
      message.textContent = result;
      close.type = "button";
      close.textContent = "閉じる";
      dialog.setAttribute("aria-labelledby", title.id);
      dialog.setAttribute("aria-describedby", message.id);
      dialog.style.cssText =
        "position:fixed;inset:0;margin:auto;max-width:min(26rem,90vw);height:fit-content;padding:1.5rem;border:1px solid var(--border,GrayText);border-radius:1rem;background:var(--background,Canvas);color:var(--foreground,CanvasText);box-shadow:0 12px 48px #0003";
      title.style.cssText = "font-size:1.1rem;font-weight:600";
      message.style.cssText = "margin:.75rem 0 1.25rem;line-height:1.6";
      close.style.cssText =
        "display:block;margin-left:auto;padding:.5rem 1rem;border-radius:.5rem;cursor:pointer;background:var(--primary,ButtonFace);color:var(--primary-foreground,ButtonText)";
      close.addEventListener("click", () => (dialog.close ? dialog.close() : dialog.remove()));
      dialog.addEventListener("close", () => dialog.remove(), { once: true });
      dialog.append(title, message, close);
      document.body.append(dialog);
      if (dialog.showModal) dialog.showModal();
      else {
        dialog.setAttribute("open", "");
        dialog.style.zIndex = "2147483647";
        close.focus();
      }
    }
    if (document.readyState === "loading")
      document.addEventListener("DOMContentLoaded", show, { once: true });
    else show();
  }
  return { importLocalPreferences, importAndNotify };
})();
