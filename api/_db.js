// Petit client Supabase (REST). Variables : SUPABASE_URL et SUPABASE_SERVICE_KEY (jamais dans le navigateur).
exports.actif = () => !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY);
exports.req = async (chemin, opts = {}) => {
  const k = process.env.SUPABASE_SERVICE_KEY;
  const r = await fetch(process.env.SUPABASE_URL + "/rest/v1/" + chemin, {
    ...opts,
    headers: { apikey: k, ...(k.startsWith("sb_") ? {} : { Authorization: "Bearer " + k }), "Content-Type": "application/json", ...(opts.headers || {}) },
  });
  if (!r.ok) throw new Error("Supabase " + r.status + " " + (await r.text()).slice(0, 200));
  const t = await r.text();
  return t ? JSON.parse(t) : null;
};
