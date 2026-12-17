"""COD06 : avancement de la vérification d'une source, et reprise après une interruption."""
import front
from api import ok, refuse

CODE = "COD06"
TITRE = "Vérification d'une source : la barre suit le téléchargement, l'envoi et la mise en place ; interrompue, elle est reprise"
THEME = "Codes"
A_VOIR = ["Référentiels › Mises à jour des référentiels, « Vérifier maintenant » avec le collecteur lancé : une barre par source, "
          "avec le pourcentage et le temps restant ; animée, sans pourcentage, pendant les calculs de la base"]

SOURCE = "atc"  # sans téléchargement : jamais vérifiée d'office


def source():
    return next(s for s in ok("/collecte")["sources"] if s["source"] == SOURCE)


def avancer(etape, **v):
    ok(f"/collecte/source/{SOURCE}/avancement", {"etape": etape, **v})
    return source()["avancement"]


def montrer(avancement, repond=True):
    """Ce que la page affiche."""
    s = {"source": SOURCE, "libelle": "Essai", "referentiels": [{"referentiel": "ref_atc", "libelle": "Classes ATC"}], "avancement": avancement}
    return front.scenario(f"return avancementMaj({front.json.dumps(s)}, {front.json.dumps(repond)});",
                          [("majs.js", "dureeMaj"), ("majs.js", "avancementMaj")], prelude='const nf = new Intl.NumberFormat("fr-FR");')


def terminer():
    ok(f"/collecte/source/{SOURCE}/etat", {"etape": "fin", "bilan": "rien de nouveau"})


def construire(S):
    terminer()
    return {}


def verifier(S, R):
    etat = f"/collecte/source/{SOURCE}/etat"
    try:
        # Rien en cours : un avancement arrivé en retard est sans effet.
        assert avancer("envoi", fait=1, total=2) is None

        ok(etat, {"etape": "debut"})
        s = source()
        assert s["en_cours"] and s["avancement"] is None
        refuse("Étape", f"/collecte/source/{SOURCE}/avancement", {"etape": "pause"})

        a = avancer("envoi", detail="ref_atc", fait=300, total=1200, lignes=300)
        assert (a["etape"], a["fait"], a["total"], a["lignes"]) == ("envoi", 300, 1200, 300), a
        v = montrer(a)
        assert v["pourcent"] == 25 and v["texte"].startswith("Envoi dans la base : Classes ATC") and not v["alerte"], v
        # Durée inconnue : pas de faux pourcentage.
        v = montrer(avancer("mise_en_place", detail="index 2 sur 4"))
        assert v["pourcent"] is None and "index 2 sur 4" in v["texte"], v

        # Temps restant, puis blocage : signalé vite pour un envoi, tard pour un calcul de la base.
        long = {"etape": "envoi", "detail": "ref_atc", "fait": 50, "total": 100, "lignes": 50, "secondes": 600, "immobile": 2}
        assert "encore 10 min" in montrer(long)["texte"]
        assert montrer({**long, "immobile": 240})["alerte"]
        calcul = {"etape": "mise_en_place", "detail": None, "fait": None, "total": None, "lignes": None, "secondes": 900, "immobile": 900}
        assert not montrer(calcul)["alerte"] and montrer({**calcul, "immobile": 2400})["alerte"]
        assert montrer(long, repond=False)["alerte"], "collecteur arrêté"

        # Le collecteur signale sa présence pendant le travail : rien ne change. Revenu libre (redémarrage), il reprend.
        assert SOURCE not in ok("/collecte/travail", {})["sources"] and source()["en_cours"]
        assert SOURCE in ok("/collecte/travail", {"libre": True})["sources"]
        s = source()
        assert not s["en_cours"] and s["demandee"] and s["avancement"] is None, s
    finally:
        ok(etat, {"etape": "debut"})
        terminer()
    s = source()
    assert not s["en_cours"] and not s["demandee"] and s["avancement"] is None, s
