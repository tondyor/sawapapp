// Мост OAuth-колбэка: провайдер возвращает код на адрес Mini App (?code&state)
// в обычном браузере — там нет initData, поэтому страница мгновенно
// перепрыгивает на t.me/<bot>?startapp=cb_<payload>, Telegram запускает Mini
// App С initData, и только из него вызывается initData-защищённый oauthCallback.
// payload = base64url("<signed-state>|<code>") — целиком внутри алфавита
// A-Za-z0-9_- (ограничение startapp).

// Username бота — публичное значение; приходит с сервера (getMe) при
// oauthStart и хранится в localStorage ("sawap_oauth_bot") до возврата
// OAuth-редиректа. Константы-заглушки больше нет.

const B64URL =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function utf8Bytes(str) {
  const out = [];
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000)
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else
      out.push(
        0xf0 | (c >> 18),
        0x80 | ((c >> 12) & 63),
        0x80 | ((c >> 6) & 63),
        0x80 | (c & 63),
      );
  }
  return out;
}

function bytesToUtf8(bytes) {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    let cp;
    if (b < 0x80) cp = b;
    else if (b < 0xe0) cp = ((b & 31) << 6) | (bytes[i + 1] & 63), (i += 1);
    else if (b < 0xf0)
      cp = ((b & 15) << 12) | ((bytes[i + 1] & 63) << 6) | (bytes[i + 2] & 63),
        (i += 2);
    else
      cp =
        ((b & 7) << 18) |
        ((bytes[i + 1] & 63) << 12) |
        ((bytes[i + 2] & 63) << 6) |
        (bytes[i + 3] & 63),
        (i += 3);
    out += String.fromCodePoint(cp);
    i += 1;
  }
  return out;
}

export function base64urlEncode(str) {
  const bytes = utf8Bytes(str);
  let out = "";
  let bits = 0;
  let acc = 0;
  for (let i = 0; i < bytes.length; i++) {
    acc = (acc << 8) | bytes[i];
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += B64URL[(acc >> bits) & 63];
    }
  }
  if (bits > 0) out += B64URL[(acc << (6 - bits)) & 63];
  return out;
}

export function base64urlDecode(s) {
  let bits = 0;
  let acc = 0;
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const v = B64URL.indexOf(s[i]);
    if (v < 0) throw new Error("invalid base64url");
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
    }
  }
  return bytesToUtf8(out);
}

// "?code=..&state=.." → { code, state } | null (страница-мост в браузере).
export function parseCallbackParams(search) {
  try {
    const q = new URLSearchParams(String(search ?? ""));
    const code = q.get("code");
    const state = q.get("state");
    if (!code || !state) return null;
    return { code, state };
  } catch {
    return null;
  }
}

// "cb_" + base64url("<signed>|<code>") — значение для startapp.
export function buildBridgePayload(signed, code) {
  return "cb_" + base64urlEncode(`${signed}|${code}`);
}

// Обратное распаковывание (валидация на фронте): → { signed, code } | null.
export function parseBridgePayload(startappValue) {
  const v = String(startappValue ?? "");
  if (!v.startsWith("cb_") || v.length <= 3) return null;
  try {
    const decoded = base64urlDecode(v.slice(3));
    const bar = decoded.indexOf("|");
    if (bar <= 0) return null;
    const signed = decoded.slice(0, bar);
    const code = decoded.slice(bar + 1);
    if (!signed || !code) return null;
    return { signed, code };
  } catch {
    return null;
  }
}

export function buildTmeUrl(botUsername, startapp) {
  return `https://t.me/${botUsername}?startapp=${encodeURIComponent(startapp)}`;
}

// Payload настройки GitHub (Manifest flow): "gh_" + base64url(code).
// Код одиночный, без state — маркер gh_ отделяет его от OAuth-моста cb_.
export function buildGhSetupPayload(code) {
  return "gh_" + base64urlEncode(String(code));
}

export function decodeGhPayload(startappValue) {
  const v = String(startappValue ?? "");
  if (!v.startsWith("gh_") || v.length <= 3) return null;
  try {
    const code = base64urlDecode(v.slice(3));
    return code || null;
  } catch {
    return null;
  }
}
