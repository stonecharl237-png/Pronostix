// /api/historique : vérifie les résultats des matchs terminés puis renvoie le taux de réussite.
const db = require("./_db");
const URL_RES = "https://api.betwatch.fr/api/v1/football/results";
let dernier = 0; // on ne vérifie les résultats qu'une fois toutes les 30 min (économie de quota)

const premier = (...v) => v.find((x) => x !== undefined && x !== null);
// Le format exact de la réponse « results » n'est pas détaillé dans la doc : lecture tolérante
function extraire(rep) {
  let liste = Array.isArray(rep) ? rep : premier(rep && rep.results, rep && rep.data);
  if (!Array.isArray(liste)) liste = Object.entries(rep || {}).map(([k, v]) => ({ match_id: k, ...(v && typeof v === "object" ? v : {}) }));
  const out = {};
  for (const it of liste) {
    const id = premier(it.match_id, it.event_id, it.eventId, it.id);
    const g1 = premier(it.goal_v1, it.score_v1, it.home_score, it.goals_v1, it.v1, it.score && it.score.v1, it.live_info && it.live_info.goal_v1);
    const g2 = premier(it.goal_v2, it.score_v2, it.away_score, it.goals_v2, it.v2, it.score && it.score.v2, it.live_info && it.live_info.goal_v2);
    if (id !== undefined && Number.isFinite(+g1) && Number.isFinite(+g2) && g1 !== null && g2 !== null) out[id] = [+g1, +g2];
  }
  return out;
}

module.exports = async (req, res) => {
  if (!db.actif()) return res.status(200).json({ configure: false });
  let diagnostic = null;
  try {
    if (Date.now() - dernier > 30 * 60e3) {
      const limite = new Date(Date.now() - 3 * 3600e3).toISOString();
      const attente = await db.req(`pronostics?resultat=is.null&heure=lt.${encodeURIComponent(limite)}&select=match_id,choix&limit=50`);
      if (attente && attente.length) {
        dernier = Date.now();
        try {
          const r = await fetch(URL_RES, {
            method: "POST",
            headers: { Authorization: "Token " + process.env.BETWATCH_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({ eventIds: attente.map((a) => Number(a.match_id)) }),
          });
          const rep = await r.json().catch(() => null);
          if (!r.ok) throw new Error("Betwatch " + r.status);
          const scores = extraire(rep);
          if (!Object.keys(scores).length) diagnostic = "Format de résultats non reconnu : " + JSON.stringify(rep).slice(0, 400);
          for (const a of attente) {
            const sc = scores[a.match_id];
            if (!sc) continue;
            const reel = sc[0] > sc[1] ? "H" : sc[0] === sc[1] ? "N" : "A";
            await db.req("pronostics?match_id=eq." + a.match_id, {
              method: "PATCH", headers: { Prefer: "return=minimal" },
              body: JSON.stringify({ resultat: reel === a.choix ? "gagne" : "perdu", score: sc[0] + "-" + sc[1] }),
            });
          }
        } catch (e) { diagnostic = String(e.message || e); }
      }
    }
    const tout = await db.req("pronostics?select=*&resultat=not.is.null&order=heure.desc&limit=500");
    const stat = (l) => ({ total: l.length, gagnes: l.filter((x) => x.resultat === "gagne").length });
    res.setHeader("Cache-Control", "s-maxage=600, stale-while-revalidate");
    res.status(200).json({
      configure: true, diagnostic,
      global: stat(tout),
      classique: stat(tout.filter((x) => x.tier === "classique")),
      vip: stat(tout.filter((x) => x.tier === "vip")),
      derniers: tout.slice(0, 15).map((x) => ({ domicile: x.domicile, exterieur: x.exterieur, pronostic: x.pronostic, cote: x.cote, resultat: x.resultat, score: x.score })),
    });
  } catch (e) {
    res.status(500).json({ erreur: String(e.message || e) });
  }
};
