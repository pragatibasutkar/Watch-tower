(() => {
  const tag = document.currentScript;
  const target = new URL("/events/" + Number(tag.dataset.app), tag.src);
  let last = 0;
  function send(kind, line = 0) {
    if (Date.now() - last < 1000) return;
    last = Date.now();
    navigator.sendBeacon(target, JSON.stringify({ kind, line }));
  }
  window.addEventListener("error", (e) =>
    send(
      ["TypeError", "ReferenceError", "RangeError", "SyntaxError"].includes(
        e.error?.name,
      )
        ? e.error.name
        : "Error",
      e.lineno,
    ),
  );
  window.addEventListener("unhandledrejection", () =>
    send("Unhandled rejection"),
  );
})();
