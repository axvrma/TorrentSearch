import { argbFromHex, hexFromArgb, Hct, SchemeTonalSpot, MaterialDynamicColors } from "/vendor/material-color.js";

const key = "torrentsearch.appearance";
const defaultSeed = "#17786e";
const darkPreference = matchMedia("(prefers-color-scheme: dark)");
const contrastPreference = matchMedia("(prefers-contrast: more)");
const modeInputs = [...document.querySelectorAll('md-radio[name="theme-mode"]')];
const seedInputs = [...document.querySelectorAll('md-radio[name="theme-seed"]')];
const customColor = document.getElementById("custom-color");

const roles = [
  "primary", "onPrimary", "primaryContainer", "onPrimaryContainer",
  "secondary", "onSecondary", "secondaryContainer", "onSecondaryContainer",
  "tertiaryContainer", "onTertiaryContainer",
  "surface", "onSurface", "onSurfaceVariant", "surfaceTint",
  "surfaceContainerLowest", "surfaceContainerLow", "surfaceContainer",
  "surfaceContainerHigh", "surfaceContainerHighest",
  "outline", "outlineVariant",
  "error", "onError", "errorContainer", "onErrorContainer",
  "inverseSurface", "inverseOnSurface", "inversePrimary", "scrim",
];

function readSettings() {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? {};
  } catch {
    return {};
  }
}

const saved = readSettings();
let mode = ["system", "light", "dark"].includes(saved.mode) ? saved.mode : "system";
let seed = typeof saved.seed === "string" && /^#[a-f0-9]{6}$/i.test(saved.seed) ? saved.seed : defaultSeed;

function applyTheme() {
  const dark = mode === "dark" || (mode === "system" && darkPreference.matches);
  const sourceColor = Hct.fromInt(argbFromHex(seed));
  const scheme = new SchemeTonalSpot(sourceColor, dark, contrastPreference.matches ? 0.5 : 0);
  const root = document.documentElement;
  root.style.colorScheme = dark ? "dark" : "light";

  for (const role of roles) {
    const name = role.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
    root.style.setProperty(`--md-sys-color-${name}`, hexFromArgb(MaterialDynamicColors[role].getArgb(scheme)));
  }

  document.querySelector('meta[name="theme-color"]').content = root.style.getPropertyValue("--md-sys-color-surface");
  for (const input of modeInputs) input.checked = input.value === mode;
  for (const input of seedInputs) input.checked = input.value === seed;
  customColor.value = seed;
}

function saveTheme() {
  try {
    localStorage.setItem(key, JSON.stringify({ mode, seed }));
  } catch {
    // The theme can still be applied for the current page.
  }
}

for (const input of modeInputs) {
  input.addEventListener("change", () => {
    mode = input.value;
    applyTheme();
    saveTheme();
  });
}
for (const input of seedInputs) {
  input.addEventListener("change", () => {
    seed = input.value;
    applyTheme();
    saveTheme();
  });
}
customColor.addEventListener("input", () => {
  seed = customColor.value;
  applyTheme();
  saveTheme();
});
darkPreference.addEventListener("change", applyTheme);
contrastPreference.addEventListener("change", applyTheme);
document.getElementById("open-appearance").addEventListener("click", () => {
  document.getElementById("appearance-dialog").show();
});
applyTheme();
