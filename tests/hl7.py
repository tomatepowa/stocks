"""Messages HL7 d'essai (IHE PAM, extension française) : ce qu'enverrait un dossier patient. Identités fictives."""
import os
import socket
import urllib.request

from api import BASE

DEBUT, FIN = b"\x0b", b"\x1c\x0d"


def adt(app, num, evenement, pid=None, pv1=None, zbe=None, mrg=None, le="20261201080000", site="", jeu="UNICODE UTF-8"):
    """Message ADT ; `pid`, `pv1`, `zbe` : champs par numéro."""
    def segment(nom, champs):
        return nom + "|" + "|".join(str(champs.get(i, "")) for i in range(1, max(champs) + 1))
    s = [f"MSH|^~\\&|{app}|{site}|STOCKS||{le}||ADT^{evenement}^ADT_A01|{num}|P|2.5^FRA^2.10|||||FRA|{jeu}", f"EVN||{le}"]
    s += [segment(n, c) for n, c in (("PID", pid), ("MRG", mrg), ("PV1", pv1), ("ZBE", zbe)) if c]
    return "\r".join(s) + "\r"


def pid(ipp, nom, prenom, naissance="19500101", sexe="F", nda="", **plus):
    return {1: 1, 3: f"{ipp}^^^CLINIQUE^PI", 5: f"{nom}^{prenom}^^^^^L", 7: naissance, 8: sexe, 18: nda, **{int(k[1:]): v for k, v in plus.items()}}


def lire(message):
    """{segment: [champs]} du premier segment de chaque nom."""
    r = {}
    for s in message.replace("\n", "\r").split("\r"):
        if s:
            c = s.split("|")
            r.setdefault(c[0], (["MSH"] if c[0] == "MSH" else []) + c)
    return r


def envoyer(message, jeu="utf-8"):
    """Par HTTP ; rend (code d'acquittement, détail)."""
    req = urllib.request.Request(BASE + "/hl7", data=message.encode(jeu), headers={"Content-Type": "application/hl7-v2"})
    with urllib.request.urlopen(req, timeout=60) as r:
        a = lire(r.read().decode(jeu))
    return a["MSA"][1], (a["ERR"][8] if "ERR" in a else "")


def accepte(message, **plus):
    code, detail = envoyer(message, **plus)
    assert code == "AA", f"{code} {detail} : {message}"


def par_mllp(*messages):
    """Plusieurs messages sur une même liaison MLLP, envoyés d'un bloc ; rend les acquittements."""
    hote, port = os.environ.get("STOCKS_HL7", "127.0.0.1:2575").split(":")
    with socket.create_connection((hote, int(port)), timeout=30) as s:
        s.sendall(b"".join(DEBUT + m.encode("utf-8") + FIN for m in messages))
        recu = b""
        while recu.count(FIN) < len(messages):
            r = s.recv(8192)
            assert r, "liaison coupée"
            recu += r
    return [lire(t.strip(DEBUT).decode("utf-8")) for t in recu.split(FIN)[:-1]]
