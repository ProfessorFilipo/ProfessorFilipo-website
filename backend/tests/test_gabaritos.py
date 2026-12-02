"""Testes do corretor de grades (app/gabaritos). Ver tests/conftest.py."""
from datetime import datetime, timedelta, timezone

import pytest

from apoio import CAPTCHA_OK, SENHA, auth, config_exemplo
from app.gabaritos import captcha
from app.gabaritos.modelos import SessaoAdmin
from app.gabaritos.seguranca import hash_senha, verificar_senha

URL_PROVA = "/gabaritos/provas/TESTE2026"
URL_PUBLICO = "/gabaritos/publico/TESTE2026"


def _iso(delta: timedelta) -> str:
    return (datetime.now(timezone.utc) + delta).isoformat()


def _enviar(client, token, config=None, prova_id="TESTE2026"):
    return client.put(f"/gabaritos/provas/{prova_id}", json=config or config_exemplo(prova_id), headers=auth(token))


def _consultar(client, prova_id="TESTE2026", captcha_token=CAPTCHA_OK):
    return client.post(f"/gabaritos/publico/{prova_id}", json={"captcha": captcha_token})


# ------------------------------------------------------------------ senha
def test_hash_de_senha():
    h = hash_senha("uma senha qualquer")
    assert h.startswith("scrypt$16384$8$1$")
    assert verificar_senha("uma senha qualquer", h)
    assert not verificar_senha("outra senha", h)
    assert hash_senha("uma senha qualquer") != h  # sal diferente a cada vez
    assert not verificar_senha("x", "formato-invalido")
    assert not verificar_senha("x", "bcrypt$1$2$3$4$5")


# ------------------------------------------------------------------ login
def test_login_e_conferencia_do_token(client, professor):
    r = client.post("/gabaritos/login", json={"usuario": "filipo", "senha": SENHA, "captcha": CAPTCHA_OK})
    assert r.status_code == 200
    dados = r.json()
    assert dados["usuario"] == "filipo" and len(dados["token"]) > 30
    expira = datetime.fromisoformat(dados["expira_em"])
    assert timedelta(days=6, hours=23) < expira - datetime.now(timezone.utc) <= timedelta(days=7)
    assert client.acoes_captcha == [captcha.ACAO_LOGIN]
    r = client.get("/gabaritos/eu", headers=auth(dados["token"]))
    assert r.status_code == 200 and r.json()["usuario"] == "filipo"


def test_login_pelo_email_sem_diferenciar_maiusculas(client, professor):
    r = client.post("/gabaritos/login", json={"usuario": "filipo@example.COM", "senha": SENHA, "captcha": CAPTCHA_OK})
    assert r.status_code == 200


def test_login_com_senha_errada_ou_usuario_inexistente(client, professor):
    for usuario, senha in [("filipo", "senha-errada"), ("ninguem", SENHA)]:
        r = client.post("/gabaritos/login", json={"usuario": usuario, "senha": senha, "captcha": CAPTCHA_OK})
        assert r.status_code == 401
        assert r.json()["detail"] == "Usuário ou senha inválidos."
        assert "token" not in r.json()


def test_login_com_captcha_invalido(client, professor):
    r = client.post("/gabaritos/login", json={"usuario": "filipo", "senha": SENHA, "captcha": "token-falso"})
    assert r.status_code == 400
    assert "token" not in r.json()


def test_limite_de_tentativas_de_login(client, professor):
    for _ in range(5):
        r = client.post("/gabaritos/login", json={"usuario": "filipo", "senha": "errada", "captcha": CAPTCHA_OK})
        assert r.status_code == 401
    r = client.post("/gabaritos/login", json={"usuario": "filipo", "senha": SENHA, "captcha": CAPTCHA_OK})
    assert r.status_code == 429


# ------------------------------------------------------------------ sessão
@pytest.mark.parametrize("metodo,url", [
    ("get", "/gabaritos/eu"), ("get", "/gabaritos/provas"), ("put", URL_PROVA),
    ("patch", URL_PROVA), ("delete", URL_PROVA), ("post", "/gabaritos/logout"),
])
def test_rotas_do_professor_exigem_login(client, metodo, url):
    corpo = {"json": {}} if metodo in ("put", "patch") else {}
    for cabecalho in [{}, {"Authorization": "Bearer token-inventado"}, {"Authorization": "Basic abc"}]:
        r = getattr(client, metodo)(url, headers=cabecalho, **corpo)
        assert r.status_code == 401, (metodo, url, cabecalho, r.text)


def test_token_vencido(client, token, Sessao):
    with Sessao() as db:
        db.query(SessaoAdmin).update({SessaoAdmin.expires_at: datetime.now(timezone.utc) - timedelta(minutes=1)})
        db.commit()
    assert client.get("/gabaritos/eu", headers=auth(token)).status_code == 401


def test_sair_revoga_o_token(client, token):
    assert client.post("/gabaritos/logout", headers=auth(token)).status_code == 200
    assert client.get("/gabaritos/eu", headers=auth(token)).status_code == 401
    assert client.get("/gabaritos/provas", headers=auth(token)).status_code == 401


def test_banco_guarda_so_o_hash_do_token(client, token, Sessao):
    with Sessao() as db:
        hashes = [s.token_hash for s in db.query(SessaoAdmin).all()]
    assert len(hashes) == 1 and token not in hashes[0] and len(hashes[0]) == 64


# ------------------------------------------------------------------ provas
def test_enviar_e_listar_prova(client, token):
    r = _enviar(client, token)
    assert r.status_code == 200, r.text
    p = r.json()
    assert (p["id"], p["codcred"], p["turma"], p["data"]) == ("TESTE2026", "00000-0", "999", "01/12/2026")
    assert p["liberado"] is False and p["liberacao_em"] is None and p["ajustes"] == {}
    lista = client.get("/gabaritos/provas", headers=auth(token)).json()["provas"]
    assert [x["id"] for x in lista] == ["TESTE2026"]
    assert lista[0]["config"]["gabarito"] == {"1": "B", "2": "C", "3": "A"}


def test_enviar_prova_com_documento_diferente_do_id(client, token):
    r = client.put(URL_PROVA, json=config_exemplo("OUTRA"), headers=auth(token))
    assert r.status_code == 422 and "documento" in r.json()["detail"]


def test_enviar_prova_com_gabarito_invalido(client, token):
    config = config_exemplo()
    config["gabarito"]["2"] = "E"  # a prova só tem A, B e C
    r = _enviar(client, token, config)
    assert r.status_code == 422 and "item 2" in r.json()["detail"]
    config = config_exemplo()
    del config["fiducials"]
    assert _enviar(client, token, config).status_code == 422


def test_enviar_prova_grande_demais(client, token):
    config = config_exemplo()
    config["enchimento"] = "x" * (300 * 1024)
    assert _enviar(client, token, config).status_code == 413


def test_id_de_prova_invalido(client, token):
    r = client.put("/gabaritos/provas/com espaco", json=config_exemplo("com espaco"), headers=auth(token))
    assert r.status_code == 422


def test_remover_prova(client, token):
    _enviar(client, token)
    assert client.delete(URL_PROVA, headers=auth(token)).status_code == 200
    assert client.get("/gabaritos/provas", headers=auth(token)).json()["provas"] == []
    assert client.delete(URL_PROVA, headers=auth(token)).status_code == 404
    assert _consultar(client).status_code == 404


# ------------------------------------------------------------------ liberação e consulta do aluno
def test_aluno_antes_de_definir_horario(client, token):
    _enviar(client, token)
    r = _consultar(client)
    assert r.status_code == 200
    dados = r.json()
    assert dados["liberado"] is False and dados["liberacao_em"] is None and dados["gabarito"] is None
    assert '"resposta"' not in r.text
    assert r.headers["cache-control"] == "no-store"
    assert client.acoes_captcha[-1] == captcha.ACAO_ALUNO


def test_aluno_antes_do_horario_de_liberacao(client, token):
    _enviar(client, token)
    r = client.patch(URL_PROVA, json={"liberacao_em": _iso(timedelta(hours=2))}, headers=auth(token))
    assert r.status_code == 200 and r.json()["liberado"] is False
    dados = _consultar(client).json()
    assert dados["liberado"] is False and dados["gabarito"] is None
    assert dados["liberacao_em"] is not None


def test_aluno_depois_do_horario_de_liberacao(client, token):
    _enviar(client, token)
    client.patch(URL_PROVA, json={"liberacao_em": _iso(-timedelta(minutes=1))}, headers=auth(token))
    dados = _consultar(client).json()
    assert dados["liberado"] is True
    assert dados["gabarito"] == [{"item": "1", "resposta": "B"}, {"item": "2", "resposta": "C"},
                                 {"item": "3", "resposta": "A"}]
    assert "pesos" not in dados and "config" not in dados


def test_liberar_agora_e_ocultar(client, token):
    _enviar(client, token)
    assert client.patch(URL_PROVA, json={"liberar_agora": True}, headers=auth(token)).json()["liberado"] is True
    assert _consultar(client).json()["liberado"] is True
    r = client.patch(URL_PROVA, json={"liberacao_em": None}, headers=auth(token))
    assert r.json()["liberado"] is False and r.json()["liberacao_em"] is None
    assert _consultar(client).json()["gabarito"] is None


def test_horario_sem_fuso_e_recusado(client, token):
    _enviar(client, token)
    r = client.patch(URL_PROVA, json={"liberacao_em": "2026-12-01T21:00:00"}, headers=auth(token))
    assert r.status_code == 422


def test_ajustes_e_questao_anulada(client, token):
    _enviar(client, token)
    r = client.patch(URL_PROVA, json={"ajustes": {"2": "#", "3": "C", "1": "B"}, "liberar_agora": True},
                     headers=auth(token))
    assert r.status_code == 200
    assert r.json()["ajustes"] == {"2": "#", "3": "C"}  # "1": "B" é igual ao original e não é guardado
    gabarito = _consultar(client).json()["gabarito"]
    assert gabarito == [{"item": "1", "resposta": "B"}, {"item": "2", "resposta": "ANULADA"},
                        {"item": "3", "resposta": "C"}]


def test_ajustes_invalidos(client, token):
    _enviar(client, token)
    assert client.patch(URL_PROVA, json={"ajustes": {"2": "Z"}}, headers=auth(token)).status_code == 422
    assert client.patch(URL_PROVA, json={"ajustes": {"9": "A"}}, headers=auth(token)).status_code == 422


def test_reenvio_mantem_liberacao_e_descarta_ajustes_que_nao_servem_mais(client, token):
    _enviar(client, token)
    client.patch(URL_PROVA, json={"ajustes": {"2": "#", "3": "C"}, "liberar_agora": True}, headers=auth(token))
    nova = config_exemplo(gabarito={"1": "A", "2": "B"}, itens=("1", "2"))
    r = _enviar(client, token, nova)
    assert r.status_code == 200
    assert r.json()["ajustes"] == {"2": "#"} and r.json()["liberado"] is True
    assert _consultar(client).json()["gabarito"] == [{"item": "1", "resposta": "A"}, {"item": "2", "resposta": "ANULADA"}]


def test_itens_com_letra_seguem_a_ordem_do_json(client, token):
    config = config_exemplo(gabarito={"1": "A", "6a": "B", "6b": "C", "10": "A"}, itens=("1", "6a", "6b", "10"))
    config["answers"]["items"] = ["1", "6a", "6b", "10"]
    _enviar(client, token, config)
    client.patch(URL_PROVA, json={"liberar_agora": True}, headers=auth(token))
    assert [g["item"] for g in _consultar(client).json()["gabarito"]] == ["1", "6a", "6b", "10"]


def test_aluno_com_captcha_invalido_ou_prova_inexistente(client, token):
    _enviar(client, token)
    client.patch(URL_PROVA, json={"liberar_agora": True}, headers=auth(token))
    r = _consultar(client, captcha_token="falso")
    assert r.status_code == 400 and "gabarito" not in r.json()
    assert _consultar(client, prova_id="NAOEXISTE").status_code == 404
    assert _consultar(client, prova_id="id com espaco").status_code == 404


# ------------------------------------------------------------------ verificação real do captcha (Cloudflare simulado)
@pytest.mark.parametrize("secret,resposta,acao,esperado", [
    ("", {"success": True, "action": "gabaritos-login"}, "gabaritos-login", False),           # sem chave: recusa
    ("0x4AAAsecreta", {"success": False}, "gabaritos-login", False),                           # Cloudflare recusou
    ("0x4AAAsecreta", {"success": True, "action": "gabaritos-login"}, "gabaritos-login", True),
    ("0x4AAAsecreta", {"success": True, "action": ""}, "gabaritos-login", False),             # token de outra página
    ("0x4AAAsecreta", {"success": True, "action": "gabaritos-aluno"}, "gabaritos-login", False),
    ("1x0000000000000000000000000000000AA", {"success": True}, "gabaritos-aluno", True),     # chave de teste local
])
def test_verificacao_do_captcha(monkeypatch, secret, resposta, acao, esperado):
    monkeypatch.setattr(captcha.settings, "turnstile_secret_key", secret)
    monkeypatch.setattr(captcha, "consultar_cloudflare", lambda s, t, ip: resposta)
    assert captcha.verificar_captcha("um-token", "1.2.3.4", acao) is esperado
    assert captcha.verificar_captcha("", "1.2.3.4", acao) is False
