"""BON13 : tout bon numéroté s'imprime (page #imprimer_bon/SOR…), stupéfiants à part avec la quantité en toutes lettres."""
from api import lire, lister
from cas._aide import PEREMPTION, nouvel_article, page, recevoir, sortir
from front import scenario

CODE = "BON13"
TITRE = "Bon imprimé : destinataire, séjour, lots et péremptions ; stupéfiant dans un tableau à part, quantité en lettres ; deux signatures"
THEME = "Bons"
A_VOIR = ["« Imprimer » sur la fiche d'un bon (et juste après son enregistrement) : bon de délivrance à joindre et à faire signer"]

FRONT = [("app.js", "nf"), ("app.js", "enUnites"), ("bons.js", "BONS_IMPRIMES"), ("bons.js", "risquesDuService"), ("bons.js", "motifRisque"),
         ("bons.js", "bonImprimeHtml"), ("achats.js", "nombreEnLettres"),
         ("sejours.js", "chercherSejours"), ("sejours.js", "patientDuBon")]
PRELUDE = """
const esc = (s) => String(s ?? ""), codeHtml = (c) => `[${c}]`, avecCodes = (s) => s, dateFr = (d) => (d ? d.split("-").reverse().join("/") : "");
const euros = (n) => `${Number(n).toFixed(2)} €`, pluriel = (n, m) => `${n} ${m}`, etiquette = async () => "", accorder = (n, u) => u;
"""


def imprimer(code):
    return scenario(f"""const b = await api("/api/e/bon/{code}");
        return bonImprimeHtml(b, await api(`/api/e/mouvement?bon_id=${{b.id}}&limit=1000`));""", FRONT, PRELUDE)


def construire(S):
    para = S["art"]["MED-GRP:para500"]["id"]
    morphine = nouvel_article(S, CODE, "Morphine 10 mg ampoule", "ampoule", liste="stupefiant")["id"]
    f = S["prix"]["MED-GRP:para500:0"]["fournisseur_id"]
    recevoir(S, "PIN:RES", para, 40, f, 0.02, f"{CODE}-BL", lot=f"{CODE}-A", peremption=PEREMPTION)
    coffre = recevoir(S, "PIN:RES", morphine, 14, f, 0.5, f"{CODE}-BL2", lot=f"{CODE}-S", peremption=PEREMPTION)["emplacement_destination_id"]
    m = sortir(S, "PIN:RES", "PIN:MED", para, 20, lot=f"{CODE}-A", sejour=f"{CODE}-SEJ", prescripteur="Dr Essai")
    sortir(S, "PIN:RES", "PIN:MED", morphine, 7, lot=f"{CODE}-S", emplacement_source_id=coffre, bon_id=m["bon_id"], sejour=f"{CODE}-SEJ", prescripteur="Dr Essai")
    b = lire("bon", m["bon_id"])
    return {"bon": b["code"], "_liens": [page(f"#imprimer_bon/{b['code']}", f"{b['code']} à imprimer")]}


def verifier(S, R):
    h = imprimer(R["bon"])
    for attendu in ("Bon de délivrance", R["bon"], S["uf"]["PIN:MED"]["code"], f"{CODE}-SEJ", "Dr Essai", f"{CODE}-A", "30/06/2029",
                    "Reçu dans le service par"):
        assert attendu in h, (attendu, h)
    courant, stups = h.split("Stupéfiants et assimilés")
    assert f"{CODE}-S" in stups and "sept" in stups and f"{CODE}-S<" not in courant, h
    # Chaque sorte de bon s'imprime.
    for sorte in ("transfert", "retour_service", "retour_fournisseur", "destruction", "deplacement", "inventaire"):
        b = lister("bon", type=sorte, limit=1)
        assert b and b[0]["code"] in imprimer(b[0]["code"]), sorte
