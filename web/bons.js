// Documents de stock : fiche d'une réception (REC…) et d'un bon (sortie SOR…, transfert TRF…, retour fournisseur RTF…).
// Leurs lignes sont des mouvements.
"use strict";

/** Étape du menu où se range un bon, et ce qu'on peut lui ajouter. */
const BONS = {
  sortie: ["Distribuer", [["sortie", "Ajouter une ligne"]]],
  retour_service: ["Distribuer", [["retour_service", "Ajouter une ligne"]]],
  transfert: ["Stocker", [["transfert", "Ajouter une ligne"]]],
  deplacement: ["Stocker", [["deplacement", "Ajouter une ligne"]]],
  destruction: ["Stocker", [["destruction", "Ajouter une ligne"]]],
  inventaire: ["Stocker", [["inventaire_plus", "Ajouter un écart en plus"], ["inventaire_moins", "Ajouter un écart en moins"]]],
  retour_fournisseur: ["Recevoir", [["retour_fournisseur", "Ajouter une ligne"]]],
};

function lignesDocument(lignes, titreLieu, lieu, valeur) {
  return `<table><thead><tr><th>Article</th><th>Lot</th><th>Péremption</th><th>${titreLieu}</th><th class="num">Quantité</th><th class="num">Montant HT</th><th></th></tr></thead><tbody>
    ${lignes.sort((a, b) => a.id - b.id).map((m) => {
      const [code, lib] = decouper(m._l_article_id);
      return `<tr><td><a href="#article/${m.article_id}"><b class="cell-code">${esc(code)}</b> ${esc(lib)}</a>${m.hors_regle ? ` <span class="badge petit alerte">Hors règle</span>` : ""}</td>
        <td>${esc(m.lot || "")}${m.numero_serie ? ` n° ${esc(m.numero_serie)}` : ""}</td><td class="${classePeremption(m.peremption)}">${dateFr(m.peremption)}</td>
        <td>${esc(lieu(m) || "")}</td><td class="num">${m.type === "inventaire_moins" ? "−" : ""}${esc(enUnites(m.quantite, m.unite_stock))}${m.saisi_en ? `<div class="discret">${esc(m.saisi_en)}</div>` : ""}</td>
        <td class="num">${valeur(m) === null ? "" : euros(m.quantite * valeur(m))}</td><td><a href="#mouvement/${m.id}">Détail</a></td></tr>`;
    }).join("")}</tbody></table>`;
}

/** Fiche d'une réception : ses lignes (lots, péremptions, rangement) et les commandes qu'elle sert. */
async function dessinerReception(r) {
  const zone = $("#bloc-reception"), lignes = await api(`/api/e/mouvement?reception_id=${r.id}&limit=1000`);
  if (!zone || !zone.isConnected) return;
  zone.innerHTML = `<div class="prix-connus-tete"><strong>${pluriel(lignes.length, "ligne")} · ${euros(r.montant)} HT</strong>
      ${r.commandes ? `<span>Commande${r.commandes.includes(",") ? "s" : ""} : ${r.commandes.split(", ").map((c) => `<a href="#commande/${c}">${esc(c)}</a>`).join(", ")}</span>` : `<span class="discret">Sans commande</span>`}</div>
    ${lignesDocument(lignes, "Rangé à", (m) => m._l_magasin_destination_id, (m) => m.prix_unitaire)}`;
}

/** Nouvelle ligne d'un bon : même magasin, même destinataire. Relu ici : un n° de séjour n'a rien à faire dans l'adresse. */
async function valeursDuBon(v) {
  const [b, lignes] = await Promise.all([api(`/api/e/bon/${encodeURIComponent(v.bon_id)}`),
    api(`/api/e/mouvement?${new URLSearchParams({ bon_id: v.bon_id, limit: "1000" })}`)]);
  const derniere = lignes.reduce((a, m) => (m.id > (a.id || 0) ? m : a), {});
  const magasin = ["retour_service", "inventaire_plus"].includes(v.type) ? "magasin_destination_id" : "magasin_source_id";
  const p = { magasin_destination_id: b.magasin_destination_id, [magasin]: b.magasin_id, uf_id: b.uf_id, sejour: b.sejour,
    fournisseur_id: b.fournisseur_id, prescripteur: derniere.prescripteur, motif: derniere.motif };
  return { ...Object.fromEntries(Object.entries(p).filter(([, x]) => x)), ...v };
}

/** Fiche d'un bon : ses lignes ; le jour même, on peut en ajouter pour le même destinataire. */
async function dessinerBon(b) {
  const [etape, ajouts] = BONS[b.type];
  marquerMenu("bon", etape);
  const zone = $("#bloc-bon"), lignes = await api(`/api/e/mouvement?bon_id=${b.id}&limit=1000`);
  if (!zone || !zone.isConnected) return;
  const duJour = new Date(b.le).toDateString() === new Date().toDateString();
  const lien = (type) => `#mouvement/nouveau?${new URLSearchParams({ etape, type, bon_id: b.id })}`;
  const valeur = lignes.reduce((n, m) => n + (m.type === "inventaire_moins" ? -1 : 1) * m.quantite * (m.valeur_unitaire || 0), 0);
  zone.innerHTML = `<div class="prix-connus-tete cd-tete"><strong>${pluriel(lignes.length, "ligne")} · ${euros(valeur)} HT</strong><span class="espace"></span>
      ${duJour ? ajouts.map(([type, lib]) => `<a class="bouton" href="${esc(lien(type))}">＋ ${lib}</a>`).join("") : ""}</div>
    ${lignesDocument(lignes, "Magasin", (m) => m._l_magasin_source_id || m._l_magasin_destination_id, (m) => m.valeur_unitaire)}`;
}
