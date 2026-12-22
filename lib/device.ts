/** Turn a browser's user-agent into a short label like "iPhone · Home screen app" or "Android phone · Chrome". */
export function deviceLabel(ua: string | null | undefined, standalone = false): string {
  const s = ua || "";
  let device = "Unknown device";
  if (/iPhone/.test(s)) device = "iPhone";
  else if (/iPad/.test(s)) device = "iPad";
  else if (/Android/.test(s)) device = /Mobile/.test(s) ? "Android phone" : "Android tablet";
  else if (/Macintosh|Mac OS X/.test(s)) device = "Mac";
  else if (/Windows/.test(s)) device = "Windows PC";
  else if (/Linux/.test(s)) device = "Linux PC";

  let browser = "Browser";
  if (standalone) browser = "Home screen app";
  else if (/Edg\//.test(s)) browser = "Edge";
  else if (/SamsungBrowser/.test(s)) browser = "Samsung Internet";
  else if (/OPR\/|Opera/.test(s)) browser = "Opera";
  else if (/CriOS|Chrome\//.test(s)) browser = "Chrome";
  else if (/FxiOS|Firefox\//.test(s)) browser = "Firefox";
  else if (/Safari\//.test(s)) browser = "Safari";

  return `${device} · ${browser}`;
}
