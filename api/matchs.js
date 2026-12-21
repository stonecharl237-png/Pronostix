// Fonction serveur Vercel : /api/matchs
// Variables d'environnement : BETWATCH_KEY (clé API) et VIP_CODES (codes VIP séparés par des virgules).
const db = require("./_db");
const URL_API = "https://api.betwatch.fr/api/v1/football/prematch";
const NB_TOTAL = 10;       // matchs proposés par jour
const NB_CLASSIQUE = 3;    // visibles par tout le monde
const FENETRE_H = 36;      // matchs dans les 36 prochaines heures
const COTE_MIN = 1.2;      // on écarte les choix trop évidents (cote trop basse)
const VOLUME_MIN = 2000;   // volume minimum pour que les cotes soient fiables

let cache = { t: 0, data: null }; // cache mémoire 1 h : économise le quota et respecte la limite de 1 requête / 40 s

function normaliser(odds) {
  const inv = odds.map((o) => 1 / o);
  const s = inv.reduce((a, b) => a + b, 0);
  return inv.map((x) => x / s);
}
const marche = (m, test) => (m.markets || []).find((x) => test(x.name || ""));

function analyser(m) {
  const mo = marche(m, (n) => n === "Match Odds");
  if (!mo || mo.runners.length !== 3) return null;
  const v1 = m.teams.v1, v2 = m.teams.v2;
  const r1 = mo.runners.find((r) => r.name === v1);
  const r2 = mo.runners.find((r) => r.name === v2);
  const rx = mo.runners.find((r) => /draw/i.test(r.name));
  if (!r1 || !r2 || !rx || !r1.odd || !r2.odd || !rx.odd) return null;

  const proba = normaliser([r1.odd, rx.odd, r2.odd]);
  const noms = [v1 + " gagne", "Match nul", v2 + " gagne"];
  const cotes = [r1.odd, rx.odd, r2.odd];
  const vols = [r1.volume || 0, rx.volume || 0, r2.volume || 0];
  const vt = vols.reduce((a, b) => a + b, 0);
  const i = proba.indexOf(Math.max(...proba));

  let signal = null, ecart = 0;
  for (let k = 0; k < 3; k++) {
    const part = vt ? vols[k] / vt : 0;
    if (part - proba[k] > ecart) { ecart = part - proba[k]; signal = k === 1 ? "Nul" : k === 0 ? v1 : v2; }
  }
  if (ecart < 0.08) signal = null;

  const ou = marche(m, (n) => /2\.5/.test(n));
  let over25 = null;
  if (ou && ou.runners.length === 2) {
    const o = ou.runners.find((r) => /over/i.test(r.name));
    const u = ou.runners.find((r) => /under/i.test(r.name));
    if (o && u && o.odd && u.odd) over25 = normaliser([o.odd, u.odd])[0];
  }

  const p = proba[i];
  return {
    match_id: m.match_id, choix: ["H", "N", "A"][i],
    ligue: m.league, heure: m.kickoff, domicile: v1, exterieur: v2,
    proba: { H: proba[0], N: proba[1], A: proba[2], over25 },
    cotes, volume: Math.round(vt), signal,
    pronostic: noms[i], cote_pronostic: cotes[i], score: p,
    confiance: p >= 0.55 ? "Élevée" : p >= 0.45 ? "Moyenne" : "Faible",
  };
}

async function charger() {
  if (cache.data && Date.now() - cache.t < 3600e3) return cache.data;
  const r = await fetch(URL_API, { headers: { Authorization: "Token " + process.env.BETWATCH_KEY } });
  if (!r.ok) throw new Error("Betwatch a répondu " + r.status + (r.status === 403 ? " (essai terminé ou abonnement inactif)" : ""));
  const data = await r.json();
  cache = { t: Date.now(), data };
  return data;
}

module.exports = async (req, res) => {
  try {
    const data = await charger();
    const now = Date.now(), fin = now + FENETRE_H * 3600e3;
    const codes = (process.env.VIP_CODES || "").split(",").map((c) => c.trim()).filter(Boolean);
    const code = String(req.headers["x-vip-code"] || "").trim();
    const vip = !!code && codes.includes(code);

    // Sélection : les 10 pronostics les plus probables selon le marché
    const choisis = data
      .filter((m) => { const t = new Date(m.kickoff).getTime(); return t > now && t < fin; })
      .map(analyser).filter(Boolean)
      .filter((m) => m.cote_pronostic >= COTE_MIN && m.volume >= VOLUME_MIN)
      .sort((a, b) => b.score - a.score)
      .slice(0, NB_TOTAL);

    // Mémorise les pronostics publiés (sans jamais les modifier ensuite) pour calculer le taux de réussite
    if (db.actif() && choisis.length) {
      try {
        await db.req("pronostics?on_conflict=match_id", {
          method: "POST",
          headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
          body: JSON.stringify(choisis.filter((m) => m.match_id).map((m, k) => ({
            match_id: m.match_id, ligue: m.ligue, heure: m.heure, domicile: m.domicile, exterieur: m.exterieur,
            pronostic: m.pronostic, choix: m.choix, cote: m.cote_pronostic, confiance: m.confiance,
            tier: k < NB_CLASSIQUE ? "classique" : "vip",
          }))),
        });
      } catch (e) { console.error("sauvegarde:", e.message); }
    }

    const classique = choisis.slice(0, NB_CLASSIQUE);
    const vipMatchs = choisis.slice(NB_CLASSIQUE).map((m) =>
      vip ? m : { ligue: m.ligue, heure: m.heure, domicile: m.domicile, exterieur: m.exterieur, verrouille: true });

    res.setHeader("Cache-Control", "private, max-age=300"); // réponse dépendant du code VIP : pas de cache partagé
    res.status(200).json({ vip, classique, vipMatchs });
  } catch (e) {
    res.status(500).json({ erreur: String(e.message || e) });
  }
};
