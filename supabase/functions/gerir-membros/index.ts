import { createClient } from "npm:@supabase/supabase-js@2.45.4";

// Cada pessoa cria a sua conta e fica à espera de aprovação.
// A conta com o email da gestão (DONA_EMAIL) é aprovada sozinha, só enquanto não houver nenhuma gestora.
const DONA_EMAIL = "stay@casadaazoia.pt";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const emailOk = (e: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "Método não suportado" }, 405);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ erro: "Pedido inválido" }, 400); }
  const acao = String(body.acao || "");

  // registo público: cria a conta pendente
  if (acao === "registar") {
    const nome = String(body.nome || "").trim().slice(0, 60);
    const email = String(body.email || "").trim().toLowerCase();
    const pw = String(body.password || "");
    if (!nome) return json({ erro: "Escreva o seu nome." }, 400);
    if (!emailOk(email)) return json({ erro: "O email não parece correto." }, 400);
    if (pw.length < 8) return json({ erro: "A palavra-passe precisa de 8 caracteres ou mais." }, 400);
    const { count } = await admin.from("membros").select("*", { count: "exact", head: true }).eq("papel", "dona").eq("ativo", true);
    const eDona = email === DONA_EMAIL && (count ?? 0) === 0;
    const { data, error } = await admin.auth.admin.createUser({ email, password: pw, email_confirm: true });
    if (error || !data.user) {
      const msg = /already|registered|exists/i.test(error?.message || "") ? "Já existe uma conta com este email. Use Entrar." : "Não foi possível criar a conta. Tente de novo.";
      return json({ erro: msg }, 400);
    }
    const { error: e2 } = await admin.from("membros").insert({ user_id: data.user.id, nome, papel: eDona ? "dona" : "limpeza", ativo: eDona, pendente: !eDona });
    if (e2) { await admin.auth.admin.deleteUser(data.user.id); return json({ erro: "Não foi possível criar a conta. Tente de novo." }, 400); }
    return json({ ok: true, aprovado: eDona });
  }

  // daqui para a frente, só a gestão com sessão
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: who } = await admin.auth.getUser(token);
  if (!who?.user) return json({ erro: "Sessão inválida. Entre de novo." }, 401);
  const { data: eu } = await admin.from("membros").select("papel,ativo").eq("user_id", who.user.id).maybeSingle();
  if (!eu || eu.papel !== "dona" || !eu.ativo) return json({ erro: "Só a gestão pode aprovar pessoas." }, 403);
  const id = String(body.user_id || "");
  if (!id) return json({ erro: "Pessoa em falta." }, 400);
  if (id === who.user.id) return json({ erro: "Não pode alterar a sua própria conta aqui." }, 400);

  if (acao === "aprovar") {
    const papel = body.papel === "dona" ? "dona" : "limpeza";
    const { error } = await admin.from("membros").update({ ativo: true, pendente: false, papel }).eq("user_id", id);
    return error ? json({ erro: error.message }, 400) : json({ ok: true });
  }
  if (acao === "recusar") {
    const { data: m } = await admin.from("membros").select("pendente").eq("user_id", id).maybeSingle();
    if (!m?.pendente) return json({ erro: "Só pode recusar pedidos à espera." }, 400);
    const { error } = await admin.auth.admin.deleteUser(id);
    return error ? json({ erro: error.message }, 400) : json({ ok: true });
  }
  if (acao === "ativo") {
    const { error } = await admin.from("membros").update({ ativo: !!body.ativo, pendente: false }).eq("user_id", id);
    return error ? json({ erro: error.message }, 400) : json({ ok: true });
  }
  if (acao === "palavra-passe") {
    const pw = String(body.password || "");
    if (pw.length < 8) return json({ erro: "A palavra-passe precisa de 8 caracteres ou mais." }, 400);
    const { error } = await admin.auth.admin.updateUserById(id, { password: pw });
    return error ? json({ erro: error.message }, 400) : json({ ok: true });
  }
  return json({ erro: "Ação desconhecida." }, 400);
});
