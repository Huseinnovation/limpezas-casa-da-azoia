import { createClient } from "npm:@supabase/supabase-js@2.45.4";

// Só a dona pode criar ou desativar contas. A primeira conta de dona é criada uma única vez pelo arranque.
const BOOTSTRAP_EMAIL = "__BOOTSTRAP__";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "Método não suportado" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ erro: "Pedido inválido" }, 400); }
  const acao = String(body.acao || "");

  // arranque: cria a primeira dona, só se ainda não existir nenhuma
  if (acao === "arranque") {
    const { count } = await admin.from("membros").select("*", { count: "exact", head: true }).eq("papel", "dona");
    if ((count ?? 0) > 0 || BOOTSTRAP_EMAIL.startsWith("__")) return json({ erro: "Arranque indisponível" }, 403);
    const email = String(body.email || "").trim().toLowerCase();
    if (email !== BOOTSTRAP_EMAIL) return json({ erro: "Arranque indisponível" }, 403);
    const pw = String(body.password || "");
    if (pw.length < 8) return json({ erro: "A palavra-passe precisa de 8 caracteres ou mais" }, 400);
    const { data, error } = await admin.auth.admin.createUser({ email, password: pw, email_confirm: true });
    if (error || !data.user) return json({ erro: error?.message || "Falhou" }, 400);
    await admin.from("membros").insert({ user_id: data.user.id, nome: String(body.nome || "Joana").slice(0, 60), papel: "dona" });
    return json({ ok: true });
  }

  // daqui para a frente, só a dona com sessão
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: who } = await admin.auth.getUser(token);
  if (!who?.user) return json({ erro: "Sessão inválida" }, 401);
  const { data: eu } = await admin.from("membros").select("papel,ativo").eq("user_id", who.user.id).maybeSingle();
  if (!eu || eu.papel !== "dona" || !eu.ativo) return json({ erro: "Só a dona pode gerir contas" }, 403);

  if (acao === "criar") {
    const nome = String(body.nome || "").trim().slice(0, 60);
    const email = String(body.email || "").trim().toLowerCase();
    const pw = String(body.password || "");
    const papel = body.papel === "dona" ? "dona" : "limpeza";
    if (!nome) return json({ erro: "Escreva o nome" }, 400);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ erro: "O email não parece correto" }, 400);
    if (pw.length < 8) return json({ erro: "A palavra-passe precisa de 8 caracteres ou mais" }, 400);
    const { data, error } = await admin.auth.admin.createUser({ email, password: pw, email_confirm: true });
    if (error || !data.user) return json({ erro: error?.message?.includes("already") ? "Já existe uma conta com este email" : (error?.message || "Falhou") }, 400);
    const { error: e2 } = await admin.from("membros").insert({ user_id: data.user.id, nome, papel });
    if (e2) return json({ erro: e2.message }, 400);
    return json({ ok: true });
  }
  if (acao === "palavra-passe") {
    const id = String(body.user_id || ""); const pw = String(body.password || "");
    if (pw.length < 8) return json({ erro: "A palavra-passe precisa de 8 caracteres ou mais" }, 400);
    const { error } = await admin.auth.admin.updateUserById(id, { password: pw });
    return error ? json({ erro: error.message }, 400) : json({ ok: true });
  }
  if (acao === "ativo") {
    const id = String(body.user_id || "");
    if (id === who.user.id) return json({ erro: "Não pode desativar a sua própria conta" }, 400);
    const { error } = await admin.from("membros").update({ ativo: !!body.ativo }).eq("user_id", id);
    return error ? json({ erro: error.message }, 400) : json({ ok: true });
  }
  return json({ erro: "Ação desconhecida" }, 400);
});
