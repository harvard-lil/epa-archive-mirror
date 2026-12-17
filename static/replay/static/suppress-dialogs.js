// Injected into every archived page, since the browser labels their dialogs with the mirror's domain
(() => {
  const suppressed = (name, result) =>
    function (message) {
      console.info(`Suppressed ${name}() from the archived page:`, message);
      return result;
    };
  window.alert = suppressed("alert", undefined);
  window.confirm = suppressed("confirm", false);
  window.prompt = suppressed("prompt", null);
})();
