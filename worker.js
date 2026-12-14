// chess-mcp: connettore MCP personale per leggere le partite pubbliche di Chess.com (Cloudflare Worker).
// Nessuna chiave, nessun accesso all'account: solo API pubblica.
const UA = "chess-mcp personale (Luigiarte, uso privato)";
const UTENTE_DEFAULT = "luigiarte";
const MESI_MAX = 3;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS"
};
const TOOLS = [
  {
    name: "ultime_partite",
    description: "Restituisce le partite pi\xF9 recenti di un giocatore di Chess.com, dalla pi\xF9 recente, con il PGN completo. Filtri: tipo (rapid, blitz, bullet, daily, tutte) e data (AAAA-MM-GG, ora italiana).",
    inputSchema: {
      type: "object",
      properties: {
        utente: { type: "string", description: "Username Chess.com. Default: luigiarte" },
        tipo: {
          type: "string",
          enum: ["rapid", "blitz", "bullet", "daily", "tutte"],
          description: "Tipo di partita. Default: tutte"
        },
        n: { type: "integer", minimum: 1, maximum: 20, description: "Quante partite. Default: 5" },
        data: { type: "string", description: "Solo le partite di questo giorno, AAAA-MM-GG (ora italiana)" },
        orologio: { type: "boolean", description: "Tieni i tempi residui {[%clk]} nel PGN. Default: false" }
      }
    }
  },
  {
    name: "partita",
    description: "Restituisce una singola partita di Chess.com dato il suo link o il suo numero (id), con il PGN completo.",
    inputSchema: {
      type: "object",
      properties: {
        link_o_id: { type: "string", description: "Link della partita (chess.com/game/live/...) o solo il numero" },
        utente: { type: "string", description: "Username di uno dei due giocatori. Default: luigiarte" },
        orologio: { type: "boolean", description: "Tieni i tempi residui nel PGN. Default: false" }
      },
      required: ["link_o_id"]
    }
  }
];
async function cj(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!r.ok) throw new Error(`Chess.com ha risposto ${r.status} per ${url}`);
  return await r.json();
}
async function archivi(utente) {
  const d = await cj(`https://api.chess.com/pub/player/${encodeURIComponent(utente)}/games/archives`);
  return d.archives ?? [];
}
function dataItalia(unix) {
  return new Date(unix * 1e3).toLocaleDateString("sv-SE", { timeZone: "Europe/Rome" });
}
function oraItalia(unix) {
  return new Date(unix * 1e3).toLocaleTimeString("it-IT", {
    timeZone: "Europe/Rome",
    hour: "2-digit",
    minute: "2-digit"
  });
}
function pulisci(pgn, orologio) {
  if (orologio) return pgn;
  return pgn.replace(/\s*\{\[%clk [^\]]*\]\}/g, "").replace(/\s\d+\.\.\.\s/g, " ").replace(/[ \t]{2,}/g, " ");
}
function scheda(g, utente, orologio) {
  const u = utente.toLowerCase();
  const colore = g.white?.username?.toLowerCase() === u ? "Bianco" : "Nero";
  const mio = colore === "Bianco" ? g.white : g.black;
  const esito = mio?.result === "win" ? "vinta" : ["agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"].includes(mio?.result) ? "patta" : "persa";
  return [
    `### ${dataItalia(g.end_time)} ${oraItalia(g.end_time)} \xB7 ${g.time_class} ${g.time_control} \xB7 ${utente} col ${colore}: ${esito} (${mio?.result})`,
    `Bianco: ${g.white?.username} (${g.white?.rating}) \u2013 Nero: ${g.black?.username} (${g.black?.rating})`,
    `Link: ${g.url}`,
    "",
    pulisci(g.pgn ?? "(PGN non disponibile)", orologio)
  ].join("\n");
}
async function ultimePartite(a) {
  const utente = String(a.utente || UTENTE_DEFAULT);
  const tipo = String(a.tipo || "tutte");
  const n = Math.min(Math.max(Number(a.n) || 5, 1), 20);
  const data = a.data ? String(a.data) : null;
  const orologio = Boolean(a.orologio);
  const lista = (await archivi(utente)).slice(-MESI_MAX).reverse();
  const trovate = [];
  for (const mese of lista) {
    const d = await cj(mese);
    const games = [...d.games ?? []].sort((x, y) => y.end_time - x.end_time);
    for (const g of games) {
      if (tipo !== "tutte" && g.time_class !== tipo) continue;
      if (data && dataItalia(g.end_time) !== data) continue;
      trovate.push(g);
      if (trovate.length >= n) break;
    }
    if (trovate.length >= n) break;
  }
  if (!trovate.length) return `Nessuna partita trovata per ${utente} (tipo: ${tipo}${data ? `, data: ${data}` : ""}) negli ultimi ${MESI_MAX} mesi.`;
  return `${trovate.length} partite di ${utente}, dalla pi\xF9 recente:

` + trovate.map((g) => scheda(g, utente, orologio)).join("\n\n---\n\n");
}
async function partita(a) {
  const utente = String(a.utente || UTENTE_DEFAULT);
  const m = String(a.link_o_id ?? "").match(/(\d{6,})/);
  if (!m) throw new Error("Non trovo il numero della partita nel link.");
  const id = m[1];
  const lista = (await archivi(utente)).slice(-MESI_MAX).reverse();
  for (const mese of lista) {
    const d = await cj(mese);
    const g = (d.games ?? []).find((x) => String(x.url ?? "").endsWith("/" + id));
    if (g) return scheda(g, utente, Boolean(a.orologio));
  }
  return `Partita ${id} non trovata tra le partite di ${utente} degli ultimi ${MESI_MAX} mesi.`;
}
const ok = (id, result) => ({ jsonrpc: "2.0", id, result });
async function gestisci(m) {
  if (!m || typeof m !== "object" || m.id === void 0 || m.id === null) return null;
  const { id, method, params } = m;
  switch (method) {
    case "initialize":
      return ok(id, {
        protocolVersion: params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "chess-mcp", version: "1.0.0" },
        instructions: "Legge le partite pubbliche di Chess.com (default: luigiarte) e restituisce i PGN."
      });
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: TOOLS });
    case "tools/call": {
      try {
        const args = params?.arguments ?? {};
        let text;
        if (params?.name === "ultime_partite") text = await ultimePartite(args);
        else if (params?.name === "partita") text = await partita(args);
        else throw new Error(`Strumento sconosciuto: ${params?.name}`);
        return ok(id, { content: [{ type: "text", text }] });
      } catch (e) {
        return ok(id, { content: [{ type: "text", text: `Errore: ${e.message}` }], isError: true });
      }
    }
    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Metodo non supportato: ${method}` } };
  }
}
const json = (body) => new Response(JSON.stringify(body), { headers: { ...CORS, "Content-Type": "application/json" } });
async function handler(req) {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: CORS });
  let msg;
  try {
    msg = await req.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
  if (Array.isArray(msg)) {
    const out = (await Promise.all(msg.map(gestisci))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
  }
  const r = await gestisci(msg);
  return r ? json(r) : new Response(null, { status: 202, headers: CORS });
}
var worker_default = { fetch: handler };
export {
  worker_default as default
};
