"""Exécute des fonctions du front (web/*.js) dans Node, contre l'API, pour vérifier ce que l'écran calcule sans
navigateur : alertes, lots proposés… Les fonctions utilisées sont reprises telles quelles de leur fichier, et `api`,
`etat.parametres`, `etat.roles`, `etat.typesEmplacement` sont fournis comme dans la page.

  executer("preparer.js", "alerteConservation", article, magasin_id, emplacement_id)
  scenario("const tr = …; return repartirBon(form, tr);", [("preparer.js", "repartirBon")], prelude="const quantiteBon = …")
"""
import json
import re
import subprocess
from pathlib import Path

import api
import connexion

WEB = Path(__file__).resolve().parents[1] / "web"

# Fonctions d'usage courant, reprises de leur fichier.
COMMUNES = [("parametres.js", "parametre"), ("parametres.js", "roleMagasin"), ("parametres.js", "typeEmplacement"),
            ("parametres.js", "aujourdhuiIso")]


def extraire(fichier, nom):
    """Texte d'une fonction (`function nom(` jusqu'à l'accolade fermante en début de ligne) ou d'une constante."""
    src = (WEB / fichier).read_text(encoding="utf-8")
    m = (re.search(rf"^(?:async )?function {nom}\(.*?^\}}", src, re.S | re.M)
         or re.search(rf"^const {nom} = .*?;$", src, re.M)
         or re.search(rf"^const {nom} = .*?^\}};$", src, re.S | re.M))
    assert m, f"{nom} introuvable dans web/{fichier}"
    return m.group(0)


def scenario(code, fonctions=(), prelude=""):
    """Rend la valeur (JSON) que renvoie `code`, corps d'une fonction asynchrone."""
    corps = "\n".join(extraire(f, n) for f, n in [*COMMUNES, *fonctions])
    script = f"""
const RACINE = {json.dumps(api.RACINE)};
const api = async (u) => {{ const r = await fetch(RACINE + u, {{ headers: {{ Cookie: {json.dumps(connexion.cookie(api.RACINE))} }} }}); if (!r.ok) throw new Error(await r.text()); return r.json(); }};
const etat = {{}};
{prelude}
{corps}
(async () => {{
  etat.parametres = Object.fromEntries((await api("/api/parametres")).map((p) => [p.cle, p.valeur]));
  etat.roles = await api("/api/e/role_magasin?limit=1000");
  etat.typesEmplacement = await api("/api/e/type_emplacement?limit=1000");
  const r = await (async () => {{ {code} }})();
  process.stdout.write(JSON.stringify(r === undefined ? null : r));
}})().catch((e) => {{ console.error(e); process.exit(1); }});
"""
    r = subprocess.run(["node", "-"], input=script.encode("utf-8"), capture_output=True)
    assert r.returncode == 0, f"node : {r.stderr.decode('utf-8', 'replace')}"
    return json.loads(r.stdout.decode("utf-8"))


def executer(fichier, fonction, *args, avec=()):
    """Appelle une fonction du front avec ces arguments (JSON) ; `avec` : autres fonctions du même fichier qu'elle utilise."""
    return scenario(f"return {fonction}(...{json.dumps(args)});", [(fichier, n) for n in [*avec, fonction]])
