from api import appeler, ok, refuse
from cas._aide import page, psql
from cas._comptes import Poste, compte, fiche, modifier_compte, profil

CODE = "CPT05"
TITRE = "Il reste toujours un compte capable de gérer les comptes ; personne ne change ses propres profils ; un compte ne s'efface pas"
THEME = "Comptes"
A_VOIR = ["Comptes et profils, sur son propre compte : les profils ne se cochent pas"]


def construire(S):
    gestion = profil("CPT05 comptes", ["Ouvrir", "ComptesGerer", "ProfilsGerer"])
    return {"compte": compte("cpt05", "Comptes", "CPT05", gestion), "profil": gestion, "_liens": [page("#comptes", "Comptes et profils")]}


def verifier(S, R):
    c, moi = fiche(R["compte"]["id"]), ok("/moi")["id"]
    p = Poste().connecter("cpt05")
    tous = next(x["id"] for x in ok("/profils") if x["tous_droits"])
    # Tous les autres comptes qui gèrent les comptes sont mis de côté, dans une transaction abandonnée à la fin.
    seul = (f"begin; update compte set actif = false where id <> {c['id']}; set constraints all immediate; set constraints all deferred; ")
    for geste in (f"update compte set actif = false where id = {c['id']}", f"update compte set fin_le = '2099-12-31' where id = {c['id']}",
                  f"delete from compte_profil where compte_id = {c['id']}",
                  f"delete from profil_droit where profil_id = {R['profil']} and droit = 'ComptesGerer'"):
        r = psql(seul + geste + "; set constraints all immediate; rollback")
        assert r.returncode and "Plus personne ne pourrait gérer les comptes" in r.stderr.decode("utf-8"), geste
    # Un profil remplacé par un autre qui le permet : accepté (vérifié à la fin seulement).
    r = psql(seul + f"delete from compte_profil where compte_id = {c['id']}; insert into compte_profil (compte_id, profil_id) values ({c['id']}, {tous}); "
             "set constraints all immediate; rollback")
    assert r.returncode == 0, r.stderr.decode("utf-8")

    refus = "Personne ne change ses propres profils"
    statut, r = p(f"/comptes/{c['id']}", {"nom": "Comptes", "actif": True, "profils": [{"profil_id": tous}]}, "PUT")
    assert statut == 403 and refus in r
    statut, r = p(f"/profils/{R['profil']}", {"libelle": "CPT05 comptes", "droits": ["ComptesGerer", "ProfilsGerer", "Detruire"]}, "PUT")
    assert statut == 403 and "Ce profil est le vôtre" in r
    refuse(refus, f"/comptes/{moi}", {"nom": "essai", "actif": True, "profils": []}, "PUT")
    # Un périmètre incomplet, inconnu ou sans lieu est refusé.
    for perimetre in ({"perimetre": "pui"}, {"perimetre": "pui", "perimetre_id": 999999}, {"perimetre_id": 1}, {"perimetre": "étage", "perimetre_id": 1}):
        statut, r = modifier_compte(c, profils=[{"profil_id": R["profil"], **perimetre}, {"profil_id": tous, **perimetre}])
        assert statut == 400 and "Périmètre" in r, r
    # Gérer les comptes ne vaut que partout : donné sur une PUI, il ne compte pas pour un dernier administrateur.
    r = psql(seul + f"update compte_profil set perimetre = 'pui', perimetre_id = {S['pui']['PIN']['id']} where compte_id = {c['id']}; set constraints all immediate; rollback")
    assert r.returncode and "Plus personne ne pourrait gérer les comptes" in r.stderr.decode("utf-8")
    assert fiche(c["id"]) == c, "rien n'a changé"
    r = psql(f"delete from compte where id = {c['id']}")
    assert r.returncode, "un compte ne s'efface pas"
    r = psql(f"update compte set identifiant = 'autre' where id = {c['id']}")
    assert r.returncode and "ne change pas" in r.stderr.decode("utf-8")
    assert appeler("/comptes", {"identifiant": "Élodie D", "nom": "X"})[0] == 400
    assert appeler("/comptes", {"identifiant": "cpt05", "nom": "X"})[0] == 409
