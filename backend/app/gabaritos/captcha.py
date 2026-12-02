"""
Verificação do Cloudflare Turnstile para o login do professor e a consulta
do aluno. Usa a mesma chave secreta do formulário de contato
(TURNSTILE_SECRET_KEY), sem alterar o código dele.

Cada página declara uma ação (data-action no widget), e conferimos que o
token veio da ação certa: um token gerado em outra página do site não serve
aqui. Com as chaves secretas de teste do Cloudflare (desenvolvimento local),
o Cloudflare não devolve a ação, então ela não é conferida.
"""
import sys
import traceback

import httpx
from fastapi import HTTPException

from app.core.config import settings

URL_VERIFICACAO = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
ACAO_LOGIN = "gabaritos-login"
ACAO_ALUNO = "gabaritos-aluno"
TAMANHO_MAX_TOKEN = 2048

# Chaves secretas de teste documentadas pelo Cloudflare: 1x… sempre aprova, 2x… sempre reprova,
# 3x… devolve "token já usado". Todas são 1x/2x/3x seguidos de zeros e terminam em AA.
_PREFIXOS_TESTE = ("1x0000000000000000000000000000000", "2x0000000000000000000000000000000",
                   "3x0000000000000000000000000000000")


def _log(mensagem: str) -> None:
    print(f"GABARITOS CAPTCHA: {mensagem}", file=sys.stderr, flush=True)


def chave_de_teste(secret: str) -> bool:
    return secret.startswith(_PREFIXOS_TESTE)


def consultar_cloudflare(secret: str, token: str, ip: str) -> dict:
    """Chamada ao siteverify. Separada para os testes poderem simulá-la."""
    with httpx.Client(timeout=10) as client:
        resposta = client.post(URL_VERIFICACAO, data={"secret": secret, "response": token, "remoteip": ip})
        return resposta.json()


def verificar_captcha(token: str, ip: str, acao: str) -> bool:
    secret = settings.turnstile_secret_key
    if not secret:
        _log("TURNSTILE_SECRET_KEY não configurada; captcha recusado.")
        return False
    if not token or len(token) > TAMANHO_MAX_TOKEN:
        return False
    try:
        resultado = consultar_cloudflare(secret, token, ip)
    except Exception:
        _log(traceback.format_exc())
        raise HTTPException(status_code=502, detail="Não foi possível verificar o captcha agora. Tente de novo.") from None
    if not resultado.get("success", False):
        _log(f"verificação recusada: {resultado}")
        return False
    if not chave_de_teste(secret) and resultado.get("action") != acao:
        _log(f"ação inesperada: {resultado.get('action')!r} (esperada {acao!r})")
        return False
    return True
