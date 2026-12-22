const installButton = document.getElementById("install-app");
const installDialog = document.getElementById("install-dialog");
const installHeading = document.getElementById("install-heading");
const standalone = matchMedia("(display-mode: standalone)");
let installPrompt;

function showInstallButton() {
  installButton.hidden = standalone.matches || navigator.standalone === true;
  installHeading.hidden = installButton.hidden;
}

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener("appinstalled", () => {
  installPrompt = undefined;
  installButton.hidden = true;
  installHeading.hidden = true;
});
standalone.addEventListener("change", showInstallButton);
showInstallButton();

installButton.addEventListener("click", async () => {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = undefined;
    try {
      await prompt.prompt();
      return;
    } catch {
      // Some browsers invalidate a saved prompt before the user opens it.
    }
  }
  document.getElementById("install-secure").hidden = window.isSecureContext;
  document.getElementById("install-instructions").hidden = !window.isSecureContext;
  installDialog.show();
});

if ("serviceWorker" in navigator && window.isSecureContext) {
  let previousController = navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (previousController) document.getElementById("update-status").hidden = false;
    previousController = navigator.serviceWorker.controller;
  });
  document.getElementById("reload-app").addEventListener("click", () => location.reload());
  navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(error => {
    console.warn("Offline app shell could not be registered.", error);
  });
}
