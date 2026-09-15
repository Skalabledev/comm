// Applies the stored theme before first paint, so there is no flash of the
// wrong palette. next-themes would do this for us, but the whole job is eight
// lines and the app has no other reason to pull in a client-state library.
const SCRIPT = `
try {
  var stored = localStorage.getItem("theme");
  var dark = stored ? stored === "dark"
    : window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", dark);
} catch (e) {}
`;

export function ThemeScript() {
  return <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />;
}
