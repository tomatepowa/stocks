"""Contrat de l'API : chaque appel des tests est comparé à ce que décrit `GET /api/openapi.json`.

La description donne les types des écrans Vue (front/openapi.json) : une réponse qui ne suit pas sa forme, un paramètre ou un
champ que la route ne connaît pas font échouer l'appel. Une route dont la réponse n'est pas décrite (`Value` en Rust, « unknown »
en TypeScript) est acceptée telle quelle. Sans dépendance : seul ce qu'utilise notre description est compris.
"""
import functools
import json
import re
import urllib.parse
import urllib.request

# Filtres d'une liste : des noms de colonnes, précédés ou non d'un signe, ou des filtres spéciaux ; décrits par `crud::lister`.
PARAMETRES_LIBRES = {"/api/e/{entite}"}
# Lignes regardées dans une longue liste, réparties du début à la fin.
LIGNES = 40


class Ecart(AssertionError):
    """Le serveur et sa description ne disent pas la même chose."""


@functools.cache
def description(racine):
    with urllib.request.urlopen(racine + "/api/openapi.json", timeout=60) as r:
        d = json.load(r)
    # Les adresses fixes d'abord : /commandes/attendues avant /commandes/{id}.
    d["_chemins"] = [(re.compile(re.sub(r"\{\w+\}", "([^/]+)", c) + "$"), c) for c in sorted(d["paths"], key=lambda c: (c.count("{"), c))]
    return d


def operation(d, chemin, methode):
    for motif, modele in d["_chemins"]:
        m = motif.match(chemin)
        if m and methode.lower() in d["paths"][modele]:
            return modele, m.groups(), d["paths"][modele][methode.lower()]
    return None, (), None


def resoudre(d, forme):
    while "$ref" in forme:
        forme = d["components"]["schemas"][forme["$ref"].rsplit("/", 1)[-1]]
    return forme


TYPES = {
    "null": lambda v: v is None,
    "boolean": lambda v: isinstance(v, bool),
    "integer": lambda v: isinstance(v, int) and not isinstance(v, bool),
    "number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool),
    "string": lambda v: isinstance(v, str),
    "array": lambda v: isinstance(v, list),
    "object": lambda v: isinstance(v, dict),
}


def ecart(d, forme, v, ou="réponse"):
    """Premier écart entre une valeur et sa forme, ou None."""
    forme = resoudre(d, forme)
    for f in forme.get("allOf", []):
        if e := ecart(d, f, v, ou):
            return e
    choix = forme.get("oneOf") or forme.get("anyOf")
    if choix:
        ecarts = [ecart(d, f, v, ou) for f in choix]
        if all(ecarts):
            # Le plus parlant : celui de la forme qui n'est pas « null ».
            return next(e for e, f in zip(ecarts, choix) if f.get("type") != "null")
    types = forme.get("type")
    if types:
        types = [types] if isinstance(types, str) else types
        if not any(TYPES[t](v) for t in types):
            return f"{ou} : {' ou '.join(types)} attendu, reçu {json.dumps(v, ensure_ascii=False)[:120]}"
    if "enum" in forme and v not in forme["enum"]:
        return f"{ou} : {v!r} n'est pas dans {forme['enum']}"
    if isinstance(v, dict):
        manque = [k for k in forme.get("required", []) if k not in v]
        if manque:
            return f"{ou} : il manque {', '.join(manque)} (reçu : {', '.join(v)})"
        champs, autres = forme.get("properties", {}), forme.get("additionalProperties")
        for k, x in v.items():
            f = champs.get(k, autres if isinstance(autres, dict) else None)
            if f and (e := ecart(d, f, x, f"{ou}.{k}")):
                return e
    if isinstance(v, list):
        places = forme.get("prefixItems")
        if places and len(v) != len(places):
            return f"{ou} : {len(places)} valeurs attendues, reçu {len(v)}"
        pas = max(1, len(v) // LIGNES)
        for i in range(0, len(v), 1 if places else pas):
            f = places[i] if places else forme.get("items")
            if isinstance(f, dict) and (e := ecart(d, f, v[i], f"{ou}[{i}]")):
                return e
    return None


def inconnus(d, forme, v, ou=""):
    """Champs envoyés que la structure du serveur ne lit pas : ils seraient ignorés sans un mot."""
    forme = resoudre(d, forme)
    for f in forme.get("oneOf", []):
        if f.get("type") != "null":
            forme = resoudre(d, f)
    if isinstance(v, list):
        return [x for i, y in enumerate(v[:LIGNES]) for x in inconnus(d, forme.get("items") or {}, y, f"{ou}[{i}]")]
    if not isinstance(v, dict) or "properties" not in forme or isinstance(forme.get("additionalProperties"), dict):
        return []
    return [f"{ou}.{k}".lstrip(".") for k in v if k not in forme["properties"]] + [
        x for k, y in v.items() if k in forme["properties"] for x in inconnus(d, forme["properties"][k], y, f"{ou}.{k}")]


def forme_json(contenu):
    return contenu.get("content", {}).get("application/json", {}).get("schema")


def verifier(racine, adresse, methode, corps, statut, reponse):
    """Compare un appel accepté à la description ; `adresse` : à partir de /api, avec ses paramètres."""
    d = description(racine)
    chemin, _, requete = adresse.partition("?")
    modele, morceaux, o = operation(d, chemin, methode)

    def refuser(quoi):
        raise Ecart(f"{methode} {adresse[:200]} ne suit pas la description de l'API : {quoi}")

    if o is None:
        refuser("route absente de la description")
    if modele not in PARAMETRES_LIBRES:
        connus = {p["name"] for p in o.get("parameters", []) if p["in"] == "query"}
        autres = sorted({k for k, _ in urllib.parse.parse_qsl(requete, keep_blank_values=True)} - connus)
        if autres:
            refuser(f"paramètres inconnus : {', '.join(autres)}")
    if corps:  # {} : simple façon d'envoyer un POST sans rien dire
        forme = forme_json(o.get("requestBody", {}))
        if forme is None:
            refuser("aucun corps attendu")
        if autres := inconnus(d, forme, corps):
            refuser(f"champs inconnus : {', '.join(autres[:8])}")
    attendue = o["responses"].get(str(statut))
    if attendue is None:
        refuser(f"statut {statut} non décrit")
    forme = forme_json(attendue)
    if forme is not None and (e := ecart(d, forme, reponse)):
        refuser(e)
    # API générique : la forme du fichier lui-même.
    if modele.startswith("/api/e/{entite}") and not modele.endswith("{col}") and reponse is not None:
        fiche = d["components"]["schemas"]["Fichiers"]["properties"].get(morceaux[0])
        if fiche is None:
            refuser(f"fichier absent de « Fichiers » : {morceaux[0]}")
        if e := ecart(d, {"items": fiche} if isinstance(reponse, list) else fiche, reponse):
            refuser(e)
