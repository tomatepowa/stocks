"""Faux fournisseur OIDC des essais : une page où l'on tape n'importe quel identifiant, sans mot de passe. Il vérifie ce que vérifie un vrai :
client et secret, adresse de retour, code à usage unique, PKCE. Bibliothèque standard seule ; sa clé est neuve à chaque lancement."""
import base64
import hashlib
import html
import json
import os
import secrets
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, parse_qsl, urlencode, urlparse

EMETTEUR = "http://oidc:9000"  # vu du serveur ; la page, elle, s'ouvre depuis le poste
PAGE = f"http://127.0.0.1:{os.environ.get('PORT_OIDC', '9000')}/autoriser"
CLIENT, SECRET = "stocks", "secret d'essai"
E = 65537


def b64(octets):
    return base64.urlsafe_b64encode(octets).rstrip(b"=").decode()


def octets(n):
    return n.to_bytes((n.bit_length() + 7) // 8, "big")


def premier(bits):
    """Nombre premier (Miller-Rabin)."""
    while True:
        n = secrets.randbits(bits) | 3 << bits - 2 | 1
        if any(n % p == 0 for p in (3, 5, 7, 11, 13, 17, 19, 23, 29, 31)) or (n - 1) % E == 0:
            continue
        d, s = n - 1, 0
        while d % 2 == 0:
            d, s = d // 2, s + 1
        for _ in range(24):
            x = pow(secrets.randbelow(n - 3) + 2, d, n)
            if x in (1, n - 1):
                continue
            for _ in range(s - 1):
                x = x * x % n
                if x == n - 1:
                    break
            else:
                break
        else:
            return n


P, Q = premier(1024), premier(1024)
N, D = P * Q, pow(E, -1, (P - 1) * (Q - 1))
CODES = {}


def signer(corps):
    """Jeton signé en RS256."""
    texte = ".".join(b64(json.dumps(x).encode()) for x in ({"alg": "RS256", "kid": "essai"}, corps))
    condense = bytes.fromhex("3031300d060960864801650304020105000420") + hashlib.sha256(texte.encode()).digest()
    bloc = b"\x00\x01" + b"\xff" * (256 - len(condense) - 3) + b"\x00" + condense
    return f"{texte}.{b64(pow(int.from_bytes(bloc, 'big'), D, N).to_bytes(256, 'big'))}"


class Fournisseur(BaseHTTPRequestHandler):
    def repondre(self, statut, corps=b"", genre="application/json", **entetes):
        corps = corps if isinstance(corps, bytes) else json.dumps(corps).encode()
        self.send_response(statut)
        for nom, valeur in {"Content-Type": genre, "Content-Length": str(len(corps)), **entetes}.items():
            self.send_header(nom, valeur)
        self.end_headers()
        self.wfile.write(corps)

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/.well-known/openid-configuration":
            return self.repondre(200, {"issuer": EMETTEUR, "authorization_endpoint": PAGE, "token_endpoint": f"{EMETTEUR}/jeton", "jwks_uri": f"{EMETTEUR}/cles",
                                       "token_endpoint_auth_methods_supported": ["client_secret_basic"]})
        if u.path == "/cles":
            return self.repondre(200, {"keys": [{"kty": "RSA", "use": "sig", "kid": "essai", "alg": "RS256", "n": b64(octets(N)), "e": b64(octets(E))}]})
        if u.path != "/autoriser":
            return self.repondre(404, {})
        p = dict(parse_qsl(u.query))
        if p.get("client_id") != CLIENT or p.get("code_challenge_method") != "S256" or not p.get("redirect_uri", "").startswith("http://127.0.0.1:"):
            return self.repondre(400, {"error": "invalid_request"})
        if not p.get("identifiant"):
            champs = "".join(f'<input type="hidden" name="{html.escape(k)}" value="{html.escape(v)}">' for k, v in p.items())
            return self.repondre(200, f"""<!doctype html><html lang="fr"><meta charset="utf-8"><title>Annuaire d'essai</title>
                <form><h1>Annuaire d'essai</h1>{champs}<label>Identifiant <input name="identifiant" autofocus></label> <button>Continuer</button></form>""".encode(),
                                  "text/html; charset=utf-8")
        code = secrets.token_urlsafe(16)
        CODES[code] = p
        self.repondre(302, Location=f"{p['redirect_uri']}?{urlencode({'code': code, 'state': p['state']})}")

    def do_POST(self):
        corps = {k: v[0] for k, v in parse_qs(self.rfile.read(int(self.headers["Content-Length"])).decode()).items()}
        attendu = "Basic " + base64.b64encode(f"{CLIENT}:{SECRET}".encode()).decode()
        p = CODES.pop(corps.get("code"), None)
        defi = b64(hashlib.sha256(corps.get("code_verifier", "").encode()).digest())
        if self.headers.get("Authorization") != attendu or not p or p["code_challenge"] != defi or p["redirect_uri"] != corps.get("redirect_uri"):
            return self.repondre(400, {"error": "invalid_grant"})
        # « ancien>nouveau » : la même personne, dont l'identifiant a changé dans l'annuaire.
        personne, _, nouveau = p["identifiant"].partition(">")
        maintenant = int(time.time())
        self.repondre(200, {"token_type": "Bearer", "access_token": secrets.token_urlsafe(8), "id_token": signer(
            {"iss": EMETTEUR, "aud": CLIENT, "sub": f"personne-{personne}", "nonce": p["nonce"], "iat": maintenant, "exp": maintenant + 300,
             "preferred_username": nouveau or personne})})


ThreadingHTTPServer(("", 9000), Fournisseur).serve_forever()
