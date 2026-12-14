// chess-mcp: connettore MCP personale per leggere le partite pubbliche di Chess.com (Cloudflare Worker).
// Nessuna chiave, nessun accesso all'account: solo API pubblica.
// v1.1: aggiunti gli strumenti "statistiche" e "archivio" (sempre e solo API pubblica).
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
  },
  {
    name: "statistiche",
    description: "Punteggi attuali e record di un giocatore di Chess.com: rapid, blitz, bullet, daily (vinte/perse/patte), problemi (massimo e minimo) e Puzzle Rush.",
    inputSchema: {
      type: "object",
      properties: {
        utente: { type: "string", description: "Username Chess.com. Default: luigiarte" }
      }
    }
  },
  {
    name: "archivio",
    description: "Tutte le partite di un periodo (un mese intero, oppure dal/al), con un riepilogo in testa: risultati per colore, sconfitte per tempo, risultati per apertura. Con pgn=false restituisce solo il riepilogo e l'elenco delle partite, senza PGN.",
    inputSchema: {
      type: "object",
      properties: {
        utente: { type: "string", description: "Username Chess.com. Default: luigiarte" },
        mese: { type: "string", description: "Mese intero, AAAA-MM. Default: il mese corrente (se non dai dal/al)" },
        dal: { type: "string", description: "Dal giorno AAAA-MM-GG compreso (ora italiana)" },
        al: { type: "string", description: "Al giorno AAAA-MM-GG compreso (ora italiana). Default: oggi" },
        tipo: {
          type: "string",
          enum: ["rapid", "blitz", "bullet", "daily", "tutte"],
          description: "Tipo di partita. Default: tutte"
        },
        pgn: { type: "boolean", description: "Includi i PGN. Default: true" },
        orologio: { type: "boolean", description: "Tieni i tempi residui nel PGN. Default: false" },
        max: { type: "integer", minimum: 1, maximum: 60, description: "Massimo di partite con PGN (le pi\xF9 recenti). Default: 30" }
      }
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
async function statistiche(a) {
  const utente = String(a.utente || UTENTE_DEFAULT);
  const s = await cj(`https://api.chess.com/pub/player/${encodeURIComponent(utente)}/stats`);
  const righe = [`Statistiche di ${utente} (dati pubblici Chess.com):`, ""];
  const nomi = { chess_rapid: "Rapid", chess_blitz: "Blitz", chess_bullet: "Bullet", chess_daily: "Daily" };
  for (const [k, nome] of Object.entries(nomi)) {
    const x = s[k];
    if (!x) continue;
    const last = x.last ? `${x.last.rating} (al ${dataItalia(x.last.date)})` : "-";
    const best = x.best ? `${x.best.rating} (il ${dataItalia(x.best.date)}${x.best.game ? `, ${x.best.game}` : ""})` : "-";
    const r = x.record ?? {};
    righe.push(`- ${nome}: attuale ${last} \xB7 record ${best} \xB7 vinte ${r.win ?? 0}, perse ${r.loss ?? 0}, patte ${r.draw ?? 0}`);
  }
  if (s.tactics) {
    const h = s.tactics.highest, l = s.tactics.lowest;
    righe.push(`- Problemi: massimo ${h?.rating ?? "-"}${h?.date ? ` (il ${dataItalia(h.date)})` : ""} \xB7 minimo ${l?.rating ?? "-"}`);
  }
  if (s.puzzle_rush?.best) righe.push(`- Puzzle Rush: record ${s.puzzle_rush.best.score} (tentativi ${s.puzzle_rush.best.total_attempts})`);
  righe.push("", "Nota: il punteggio attuale dei problemi e lo storico dei problemi non sono nell'API pubblica.");
  return righe.join("\n");
}
function meseDi(giorno) {
  return giorno.slice(0, 7);
}
function esitoDi(g, u) {
  const mio = g.white?.username?.toLowerCase() === u ? g.white : g.black;
  const r = mio?.result;
  if (r === "win") return "vinta";
  if (["agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"].includes(r)) return "patta";
  return "persa";
}
function aperturaDi(g) {
  const m = String(g.eco ?? "").match(/openings\/([^/?#]+)/);
  if (!m) return "Sconosciuta";
  return m[1].replace(/-\d.*$/, "").replace(/-/g, " ");
}
async function archivio(a) {
  const utente = String(a.utente || UTENTE_DEFAULT);
  const u = utente.toLowerCase();
  const tipo = String(a.tipo || "tutte");
  const conPgn = a.pgn === void 0 ? true : Boolean(a.pgn);
  const orologio = Boolean(a.orologio);
  const max = Math.min(Math.max(Number(a.max) || 30, 1), 60);
  const oggi = dataItalia(Date.now() / 1e3);
  let dal, al;
  if (a.dal || a.al) {
    dal = String(a.dal || `${meseDi(String(a.al))}-01`);
    al = String(a.al || oggi);
  } else {
    const mese = String(a.mese || meseDi(oggi));
    if (!/^\d{4}-\d{2}$/.test(mese)) throw new Error("Il mese va scritto AAAA-MM, per esempio 2026-12.");
    dal = `${mese}-01`;
    al = `${mese}-31`;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dal) || !/^\d{4}-\d{2}-\d{2}$/.test(al)) throw new Error("Le date vanno scritte AAAA-MM-GG.");
  // Un giorno italiano pu\xF2 cadere nell'archivio del mese UTC precedente: prendo anche quello.
  const mesi = (await archivi(utente)).filter((url) => {
    const m = url.match(/(\d{4})\/(\d{2})$/);
    if (!m) return false;
    const am = `${m[1]}-${m[2]}`;
    return am >= meseDi(dal) && am <= meseDi(al) || am === prevMese(meseDi(dal));
  });
  if (mesi.length > 7) throw new Error("Periodo troppo lungo: al massimo 6 mesi per volta.");
  const tutte = [];
  for (const url of mesi) {
    const d = await cj(url);
    for (const g of d.games ?? []) {
      const giorno = dataItalia(g.end_time);
      if (giorno < dal || giorno > al) continue;
      if (tipo !== "tutte" && g.time_class !== tipo) continue;
      tutte.push(g);
    }
  }
  tutte.sort((x, y) => y.end_time - x.end_time);
  const periodo = a.dal || a.al ? `dal ${dal} al ${al}` : `mese ${meseDi(dal)}`;
  if (!tutte.length) return `Nessuna partita di ${utente} (tipo: ${tipo}) nel periodo: ${periodo}.`;
  const conta = (lista) => {
    const c = { vinta: 0, persa: 0, patta: 0 };
    for (const g of lista) c[esitoDi(g, u)]++;
    return `${lista.length} partite: ${c.vinta} vinte, ${c.persa} perse, ${c.patta} patte`;
  };
  const bianco = tutte.filter((g) => g.white?.username?.toLowerCase() === u);
  const nero = tutte.filter((g) => g.white?.username?.toLowerCase() !== u);
  const perseTempo = tutte.filter((g) => {
    const mio = g.white?.username?.toLowerCase() === u ? g.white : g.black;
    return mio?.result === "timeout";
  }).length;
  const vinteTempo = tutte.filter((g) => {
    const avv = g.white?.username?.toLowerCase() === u ? g.black : g.white;
    return avv?.result === "timeout";
  }).length;
  const aperture = {};
  for (const g of tutte) {
    const col = g.white?.username?.toLowerCase() === u ? "B" : "N";
    const k = `${aperturaDi(g)} (${col === "B" ? "Bianco" : "Nero"})`;
    aperture[k] ??= { vinta: 0, persa: 0, patta: 0 };
    aperture[k][esitoDi(g, u)]++;
  }
  const righeAp = Object.entries(aperture).sort((x, y) => y[1].vinta + y[1].persa + y[1].patta - (x[1].vinta + x[1].persa + x[1].patta)).slice(0, 12).map(([k, c]) => `  - ${k}: +${c.vinta} -${c.persa} =${c.patta}`);
  const elenco = tutte.map((g) => {
    const col = g.white?.username?.toLowerCase() === u ? "Bianco" : "Nero";
    const avv = col === "Bianco" ? g.black : g.white;
    const mio = col === "Bianco" ? g.white : g.black;
    return `- ${dataItalia(g.end_time)} ${oraItalia(g.end_time)} \xB7 ${g.time_class} \xB7 col ${col} vs ${avv?.username} (${avv?.rating}) \xB7 ${esitoDi(g, u)} (${mio?.result}) \xB7 ${aperturaDi(g)} \xB7 ${g.url}`;
  });
  const out = [
    `Archivio di ${utente} \xB7 ${periodo} \xB7 tipo: ${tipo}`,
    "",
    "RIEPILOGO",
    `- Totale: ${conta(tutte)}`,
    `- Col Bianco: ${conta(bianco)}`,
    `- Col Nero: ${conta(nero)}`,
    `- Perse per tempo: ${perseTempo} \xB7 vinte per tempo: ${vinteTempo}`,
    "- Per apertura (pi\xF9 giocate):",
    ...righeAp,
    "",
    "ELENCO (dalla pi\xF9 recente)",
    ...elenco
  ];
  if (conPgn) {
    const conPgnLista = tutte.slice(0, max);
    out.push("", `PGN (${conPgnLista.length} di ${tutte.length}, le pi\xF9 recenti)`, "");
    out.push(conPgnLista.map((g) => scheda(g, utente, orologio)).join("\n\n---\n\n"));
  }
  return out.join("\n");
}
function prevMese(m) {
  let [y, mm] = m.split("-").map(Number);
  mm -= 1;
  if (mm === 0) {
    mm = 12;
    y -= 1;
  }
  return `${y}-${String(mm).padStart(2, "0")}`;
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
        serverInfo: { name: "chess-mcp", version: "1.1.0" },
        instructions: "Legge le partite pubbliche di Chess.com (default: luigiarte) e restituisce i PGN, le statistiche pubbliche e l'archivio di un periodo con riepilogo."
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
        else if (params?.name === "statistiche") text = await statistiche(args);
        else if (params?.name === "archivio") text = await archivio(args);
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
