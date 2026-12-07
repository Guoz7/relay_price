export function toggleTheme(): "light" | "dark" {
  const isDark = document.documentElement.classList.toggle("dark");
  const next = isDark ? "dark" : "light";
  try {
    localStorage.setItem("theme", next);
  } catch {
    // ignore
  }
  return next;
}

export function isDarkTheme(): boolean {
  return document.documentElement.classList.contains("dark");
}
