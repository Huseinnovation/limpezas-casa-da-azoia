import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";

// Notificações no iPhone da app Limpezas Casa da Azóia.
// "chave" é pública (devolve a chave VAPID pública). As outras ações só correm com o segredo da base de dados.
const MESES = ["janeiro","fevereiro","março","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const eur = (n: number) => (Math.round(n * 100) / 100).toLocaleString("pt-PT") + " €";
const nomeMes = (m: string) => MESES[+m.slice(5, 7) - 1] || m;
const proxMes = (m: string) => { let y = +m.slice(0, 4), mm = +m.slice(5, 7) + 1; if (mm > 12) { mm = 1; y++; } return y + "-" + String(mm).padStart(2, "0"); };
const hojeLisboa = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "Método não suportado" }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ erro: "Pedido inválido" }, 400); }
  const acao = String(body.acao || "");

  // chaves VAPID: criadas uma vez e guardadas só no servidor
  let { data: vap } = await db.rpc("config_vapid");
  if (!vap?.vapid_public || !vap?.vapid_private) {
    const k = webpush.generateVAPIDKeys();
    await db.rpc("guardar_vapid", { pub: k.publicKey, priv: k.privateKey });
    ({ data: vap } = await db.rpc("config_vapid"));
  }
  if (acao === "chave") return json({ chave: vap.vapid_public });

  const { data: seg } = await db.rpc("segredo_notificar");
  if (!seg || req.headers.get("x-segredo") !== seg) return json({ erro: "Sem autorização" }, 401);
  webpush.setVapidDetails("mailto:stay@casadaazoia.pt", vap.vapid_public, vap.vapid_private);

  async function enviar(papel: "dona" | "limpeza", msg: { title: string; body: string; tag: string }, excluir?: string) {
    const { data: ms } = await db.from("membros").select("user_id").eq("papel", papel).eq("ativo", true);
    const ids = (ms || []).map((m) => m.user_id).filter((id) => id !== excluir);
    if (!ids.length) return 0;
    const { data: subs } = await db.from("push_subs").select("*").in("user_id", ids);
    let n = 0;
    for (const s of subs || []) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ ...msg, url: "/" }), { TTL: 86400 });
        n++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await db.from("push_subs").delete().eq("endpoint", s.endpoint);
      }
    }
    return n;
  }

  if (acao === "registo") {
    const { data: r } = await db.from("registos").select("*").eq("id", String(body.id || "")).maybeSingle();
    if (!r) return json({ ok: true, enviados: 0 });
    const mes = String(r.data).slice(0, 7);
    const { data: doMes } = await db.from("registos").select("valor").gte("data", mes + "-01").lt("data", proxMes(mes) + "-01");
    const tot = (doMes || []).reduce((a, x) => a + Number(x.valor || 0), 0);
    const tit = r.tipo === "saida" ? "Saída de hóspedes" : r.tipo === "lavandaria" ? "Lavandaria" : "Limpeza parcial";
    const quem = String(r.autor_nome || "Alguém").split(" ")[0];
    const n = await enviar("dona", {
      title: `${quem} registou: ${tit}, ${eur(Number(r.valor))}`,
      body: `${r.descricao}. Total de ${nomeMes(mes)}: ${eur(tot)}.`,
      tag: "registo-" + r.id,
    }, r.autor);
    return json({ ok: true, enviados: n });
  }

  if (acao === "pagamento") {
    const { data: p } = await db.from("pagamentos").select("*").eq("mes", String(body.mes || "")).maybeSingle();
    if (!p) return json({ ok: true, enviados: 0 });
    const quem = String(p.pago_por_nome || "A Joana").split(" ")[0];
    const n = await enviar("limpeza", {
      title: `Pagamento de ${nomeMes(p.mes)}`,
      body: `${quem} marcou ${nomeMes(p.mes)} como pago: ${eur(Number(p.valor))}.`,
      tag: "pago-" + p.mes,
    });
    return json({ ok: true, enviados: n });
  }

  if (acao === "lembrete") {
    const mesAtual = hojeLisboa().slice(0, 7);
    const { data: regs } = await db.from("registos").select("data,valor").lt("data", mesAtual + "-01");
    const { data: pags } = await db.from("pagamentos").select("mes,valor");
    const pago: Record<string, number> = {};
    (pags || []).forEach((p) => (pago[p.mes] = Number(p.valor)));
    const tot: Record<string, number> = {};
    (regs || []).forEach((r) => { const m = String(r.data).slice(0, 7); tot[m] = (tot[m] || 0) + Number(r.valor); });
    const falta = Object.keys(tot).sort().map((m) => ({ m, v: tot[m] - (pago[m] || 0) })).filter((x) => x.v > 0.001);
    if (!falta.length) return json({ ok: true, enviados: 0 });
    const soma = falta.reduce((a, x) => a + x.v, 0);
    const lista = falta.map((x) => `${nomeMes(x.m)} ${eur(x.v)}`).join(", ");
    const n = await enviar("dona", {
      title: falta.length === 1 ? `Limpezas de ${nomeMes(falta[0].m)} por pagar` : `Limpezas por pagar: ${eur(soma)}`,
      body: falta.length === 1 ? `Falta pagar ${eur(soma)}. Toque para abrir e marcar como pago.` : `${lista}. Toque para abrir e marcar como pago.`,
      tag: "lembrete",
    });
    return json({ ok: true, enviados: n });
  }

  if (acao === "fim_mes") {
    const hoje = hojeLisboa();
    const amanha = new Date(hoje + "T12:00:00Z"); amanha.setUTCDate(amanha.getUTCDate() + 1);
    if (amanha.getUTCDate() !== 1 && !body.forcar) return json({ ok: true, enviados: 0, motivo: "não é o último dia" });
    const m = nomeMes(hoje.slice(0, 7));
    const n = await enviar("limpeza", {
      title: `Hoje é o último dia de ${m}`,
      body: `Confirme que todas as limpezas e lavandarias de ${m} estão registadas na app.`,
      tag: "fim-" + hoje.slice(0, 7),
    });
    return json({ ok: true, enviados: n });
  }

  if (acao === "sync") {
    const { data: url } = await db.rpc("config_ical");
    if (!url) return json({ erro: "Sem link iCal" }, 400);
    const r = await fetch(String(url));
    if (!r.ok) return json({ erro: "iCal " + r.status }, 502);
    const txt = (await r.text()).replace(/\r?\n[ \t]/g, "");
    const evs = txt.split("BEGIN:VEVENT").slice(1).map((b) => b.split("END:VEVENT")[0]);
    const campo = (b: string, k: string) => { const m = b.match(new RegExp("^" + k + "[^:\\n]*:(.*)$", "m")); return m ? m[1].trim() : ""; };
    const dia = (v: string) => v.slice(0, 4) + "-" + v.slice(4, 6) + "-" + v.slice(6, 8);
    const hoje = hojeLisboa();
    const novas: { uid: string; checkin: string; checkout: string; hospede: string; noites: number; ref: string }[] = [];
    for (const b of evs) {
      const sum = campo(b, "SUMMARY");
      if (!sum || /blocked/i.test(sum)) continue;
      const m = sum.match(/^(.*?)\s*\((\w+)\)\s*$/);
      const ci = dia(campo(b, "DTSTART")), co = dia(campo(b, "DTEND"));
      const n = Math.round((Date.parse(co) - Date.parse(ci)) / 86400000);
      novas.push({ uid: campo(b, "UID"), checkin: ci, checkout: co, hospede: (m ? m[1] : sum).trim().slice(0, 60), noites: n, ref: m ? m[2] : "" });
    }
    const { data: antes } = await db.from("reservas").select("uid");
    const tinha = new Set((antes || []).map((x) => x.uid));
    const primeira = tinha.size === 0;
    if (novas.length) await db.from("reservas").upsert(novas.map((x) => ({ ...x, atualizado: new Date().toISOString() })), { onConflict: "uid" });
    // reservas futuras que desapareceram (canceladas) saem da lista
    const vivos = new Set(novas.map((x) => x.uid));
    const fora = (antes || []).map((x) => x.uid).filter((u) => !vivos.has(u));
    if (fora.length) await db.from("reservas").delete().in("uid", fora).gte("checkout", hoje);
    let enviados = 0;
    if (!primeira) {
      for (const x of novas.filter((x) => !tinha.has(x.uid) && x.checkout >= hoje)) {
        const fmt = (d: string) => +d.slice(8, 10) + " de " + nomeMes(d);
        const msg = { title: "Nova reserva na Casa da Azóia", body: `${x.hospede}: entra a ${fmt(x.checkin)} e sai a ${fmt(x.checkout)}. Limpeza de saída a ${fmt(x.checkout)}.`, tag: "res-" + x.uid };
        enviados += await enviar("dona", msg);
        enviados += await enviar("limpeza", msg);
      }
    }
    return json({ ok: true, reservas: novas.length, removidas: fora.length, enviados });
  }

  if (acao === "vespera") {
    const hoje = hojeLisboa();
    const am = new Date(hoje + "T12:00:00Z"); am.setUTCDate(am.getUTCDate() + 1);
    const amanha = am.toISOString().slice(0, 10);
    const { data: rs } = await db.from("reservas").select("*").eq("checkout", amanha);
    let n = 0;
    for (const x of rs || []) {
      n += await enviar("limpeza", {
        title: "Amanhã há saída de hóspedes",
        body: `${x.hospede} sai amanhã, ${+amanha.slice(8, 10)} de ${nomeMes(amanha)}. Depois da limpeza, registe-a na app.`,
        tag: "vesp-" + x.uid,
      });
    }
    return json({ ok: true, enviados: n });
  }

  return json({ erro: "Ação desconhecida" }, 400);
});
