export const escHtml = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/* Мини-разметка: **жирный**, *курсив*, `код`, [ссылка](https://…) → HTML Telegram.
   Клиент использует ту же логику для предпросмотра. */
export function toHtml(src) {
  const codes = [];
  let s = String(src || "").replace(/`([^`\n]+)`/g, (m, c) => {
    codes.push(c);
    return "\u0000" + (codes.length - 1) + "\u0000";
  });
  s = escHtml(s)
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, "$1<i>$2</i>")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (m, t, u) =>
      '<a href="' + u.replace(/"/g, "&quot;") + '">' + t + "</a>");
  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => "<code>" + escHtml(codes[+i]) + "</code>");
}

export function composeHtml(title, text) {
  return ((title ? "<b>" + escHtml(title) + "</b>\n\n" : "") + toHtml(text)).trim();
}
