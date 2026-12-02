"""
Rotas do corretor de grades (prefixo /gabaritos).

Professor (exigem "Authorization: Bearer <token>"):
    POST   /gabaritos/login           usuário + senha + captcha -> token (7 dias)
    POST   /gabaritos/logout          revoga a sessão atual
    GET    /gabaritos/eu              confere se o token ainda vale
    GET    /gabaritos/provas          todas as provas, com o JSON completo
    PUT    /gabaritos/provas/{id}     envia ou substitui o JSON de uma prova
    PATCH  /gabaritos/provas/{id}     ajustes de gabarito e horário de liberação
    DELETE /gabaritos/provas/{id}     remove a prova

Aluno (público, com captcha):
    POST   /gabaritos/publico/{id}    situação da prova; o gabarito só depois da liberação
"""
import json
import re
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response
from pydantic import AwareDatetime, BaseModel, Field
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.limiter import get_client_ip, limiter
from app.gabaritos import captcha
from app.gabaritos.modelos import ProvaGabarito, SessaoAdmin
from app.gabaritos.seguranca import (
    DURACAO_SESSAO,
    Professor,
    agora,
    exigir_professor,
    hash_ficticio,
    novo_token,
    utc,
    verificar_senha,
)
from app.models.admin_user import AdminUser

router = APIRouter(prefix="/gabaritos", tags=["gabaritos"])

ID_VALIDO = re.compile(r"^[A-Za-z0-9_.-]{1,80}$")
TAMANHO_MAX_JSON = 256 * 1024
ANULADA = "#"
LETRAS_PADRAO = ["A", "B", "C", "D", "E"]


# ---------------------------------------------------------------- entradas
class LoginEntrada(BaseModel):
    usuario: str = Field(min_length=1, max_length=255)
    senha: str = Field(min_length=1, max_length=200)
    captcha: str = Field(min_length=1, max_length=captcha.TAMANHO_MAX_TOKEN)


class ConsultaEntrada(BaseModel):
    captcha: str = Field(min_length=1, max_length=captcha.TAMANHO_MAX_TOKEN)


class AlteracaoProva(BaseModel):
    ajustes: dict[str, str] | None = None        # mapa completo: {"item": "B"} ou {"item": "#"}
    liberacao_em: AwareDatetime | None = None    # enviar null para ocultar
    liberar_agora: bool = False                  # usa o relógio do servidor


# ---------------------------------------------------------------- utilidades
def _chave_natural(s: str) -> list:
    return [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", s)]


def _itens(config: dict) -> list[str]:
    respostas = config.get("answers") or {}
    if isinstance(respostas.get("items"), list) and respostas["items"]:
        return [str(i) for i in respostas["items"]]
    return sorted((respostas.get("bubbles") or {}).keys(), key=_chave_natural)


def _letras(config: dict) -> list[str]:
    letras = (config.get("answers") or {}).get("letters") or LETRAS_PADRAO
    return [str(x) for x in letras]


def _checar_id(prova_id: str) -> None:
    if not ID_VALIDO.match(prova_id):
        raise HTTPException(status_code=422, detail="ID de prova inválido: use letras, números, '_', '.' ou '-'.")


def _validar_config(prova_id: str, config: dict) -> list[str]:
    erros: list[str] = []
    if config.get("documento") != prova_id:
        erros.append(f"o campo 'documento' ({config.get('documento')!r}) precisa ser igual ao ID da prova ({prova_id})")
    respostas = config.get("answers")
    if not isinstance(respostas, dict) or not isinstance(respostas.get("bubbles"), dict) or not respostas["bubbles"]:
        erros.append("falta 'answers.bubbles' com as bolhas das questões")
    else:
        letras, gabarito = _letras(config), config.get("gabarito")
        if not isinstance(gabarito, dict):
            erros.append("falta o 'gabarito'")
        else:
            for item in _itens(config):
                if item not in respostas["bubbles"]:
                    erros.append(f"o item {item} não tem bolhas em 'answers.bubbles'")
                if gabarito.get(item) not in letras:
                    erros.append(f"o gabarito do item {item} ({gabarito.get(item)!r}) não é uma das letras {letras}")
    if not isinstance(config.get("fiducials"), dict):
        erros.append("faltam os marcadores dos cantos ('fiducials')")
    return erros[:8]


def _ajustes_validos(ajustes: dict, config: dict) -> dict:
    """Mantém só ajustes de itens e letras que existem e que diferem do gabarito original."""
    itens, letras, original = set(_itens(config)), set(_letras(config)), config.get("gabarito") or {}
    return {it: v for it, v in ajustes.items() if it in itens and (v == ANULADA or v in letras) and v != original.get(it)}


def _liberado(prova: ProvaGabarito) -> bool:
    liberacao = utc(prova.liberacao_em)
    return liberacao is not None and agora() >= liberacao


def _gabarito_efetivo(prova: ProvaGabarito) -> list[dict]:
    original, ajustes = prova.config.get("gabarito") or {}, prova.ajustes or {}
    saida = []
    for item in _itens(prova.config):
        valor = ajustes.get(item, original.get(item, ""))
        saida.append({"item": item, "resposta": "ANULADA" if valor == ANULADA else valor})
    return saida


def _iso(dt) -> str | None:
    dt = utc(dt)
    return dt.isoformat() if dt else None


def _para_professor(prova: ProvaGabarito) -> dict:
    return {
        "id": prova.id, "codcred": prova.codcred, "turma": prova.turma, "data": prova.data_prova,
        "config": prova.config, "ajustes": prova.ajustes or {},
        "liberacao_em": _iso(prova.liberacao_em), "liberado": _liberado(prova),
        "atualizado_em": _iso(prova.updated_at),
    }


def _buscar(db: Session, prova_id: str) -> ProvaGabarito:
    _checar_id(prova_id)
    prova = db.get(ProvaGabarito, prova_id)
    if prova is None:
        raise HTTPException(status_code=404, detail="Prova não encontrada.")
    return prova


# ---------------------------------------------------------------- login
@router.post("/login")
@limiter.limit("5/minute")
def login(request: Request, dados: LoginEntrada, db: Session = Depends(get_db)):
    if not captcha.verificar_captcha(dados.captcha, get_client_ip(request), captcha.ACAO_LOGIN):
        raise HTTPException(status_code=400, detail="Não foi possível confirmar o captcha. Tente de novo.")
    nome = dados.usuario.strip()
    usuario = db.query(AdminUser).filter(
        or_(AdminUser.username == nome, func.lower(AdminUser.email) == nome.lower())
    ).first()
    senha_ok = verificar_senha(dados.senha, usuario.password_hash if usuario else hash_ficticio())
    if usuario is None or not senha_ok:
        raise HTTPException(status_code=401, detail="Usuário ou senha inválidos.")
    token, token_hash = novo_token()
    expira = agora() + DURACAO_SESSAO
    db.add(SessaoAdmin(admin_user_id=usuario.id, token_hash=token_hash, expires_at=expira))
    usuario.last_login_at = agora()
    db.commit()
    return {"token": token, "expira_em": expira.isoformat(), "usuario": usuario.username}


@router.post("/logout")
def logout(professor: Professor = Depends(exigir_professor), db: Session = Depends(get_db)):
    professor.sessao.revoked_at = agora()
    db.commit()
    return {"status": "ok"}


@router.get("/eu")
def eu(professor: Professor = Depends(exigir_professor)):
    return {"usuario": professor.usuario.username, "expira_em": _iso(professor.sessao.expires_at)}


# ---------------------------------------------------------------- provas (professor)
@router.get("/provas")
def listar_provas(professor: Professor = Depends(exigir_professor), db: Session = Depends(get_db)):
    provas = db.query(ProvaGabarito).order_by(ProvaGabarito.id).all()
    return {"provas": [_para_professor(p) for p in provas]}


@router.put("/provas/{prova_id}")
def enviar_prova(
    prova_id: str,
    config: dict[str, Any] = Body(...),
    professor: Professor = Depends(exigir_professor),
    db: Session = Depends(get_db),
):
    _checar_id(prova_id)
    if len(json.dumps(config, ensure_ascii=False).encode("utf-8")) > TAMANHO_MAX_JSON:
        raise HTTPException(status_code=413, detail="O JSON da prova passa de 256 KB.")
    erros = _validar_config(prova_id, config)
    if erros:
        raise HTTPException(status_code=422, detail="JSON da grade inválido: " + "; ".join(erros) + ".")
    parametros = (config.get("qr") or {}).get("parametros") or {}
    prova = db.get(ProvaGabarito, prova_id)
    if prova is None:
        prova = ProvaGabarito(id=prova_id, ajustes={}, created_by=professor.usuario.id)
        db.add(prova)
    prova.config = config
    prova.ajustes = _ajustes_validos(dict(prova.ajustes or {}), config)
    prova.codcred = (str(parametros.get("codcred") or "")[:30]) or None
    prova.turma = (str(parametros.get("turma") or "")[:30]) or None
    prova.data_prova = (str(parametros.get("data") or "")[:10]) or None
    prova.updated_at = agora()
    db.commit()
    db.refresh(prova)
    return _para_professor(prova)


@router.patch("/provas/{prova_id}")
def alterar_prova(
    prova_id: str,
    dados: AlteracaoProva,
    professor: Professor = Depends(exigir_professor),
    db: Session = Depends(get_db),
):
    prova = _buscar(db, prova_id)
    if dados.ajustes is not None:
        itens, letras = set(_itens(prova.config)), set(_letras(prova.config))
        for item, valor in dados.ajustes.items():
            if item not in itens:
                raise HTTPException(status_code=422, detail=f"O item {item} não existe nesta prova.")
            if valor != ANULADA and valor not in letras:
                raise HTTPException(status_code=422, detail=f"Resposta inválida para o item {item}: {valor!r}.")
        prova.ajustes = _ajustes_validos(dados.ajustes, prova.config)
    if dados.liberar_agora:
        prova.liberacao_em = agora()
    elif "liberacao_em" in dados.model_fields_set:
        prova.liberacao_em = utc(dados.liberacao_em)
    prova.updated_at = agora()
    db.commit()
    db.refresh(prova)
    return _para_professor(prova)


@router.delete("/provas/{prova_id}")
def remover_prova(prova_id: str, professor: Professor = Depends(exigir_professor), db: Session = Depends(get_db)):
    prova = _buscar(db, prova_id)
    db.delete(prova)
    db.commit()
    return {"status": "removida"}


# ---------------------------------------------------------------- aluno (público)
@router.post("/publico/{prova_id}")
@limiter.limit("120/minute")
def consultar_gabarito(
    prova_id: str,
    request: Request,
    response: Response,
    dados: ConsultaEntrada,
    db: Session = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"
    if not captcha.verificar_captcha(dados.captcha, get_client_ip(request), captcha.ACAO_ALUNO):
        raise HTTPException(status_code=400, detail="Não foi possível confirmar o captcha. Tente de novo.")
    if not ID_VALIDO.match(prova_id):
        raise HTTPException(status_code=404, detail="Prova não encontrada.")
    prova = db.get(ProvaGabarito, prova_id)
    if prova is None:
        raise HTTPException(status_code=404, detail="Prova não encontrada.")
    liberado = _liberado(prova)
    return {
        "id": prova.id, "codcred": prova.codcred, "turma": prova.turma, "data": prova.data_prova,
        "liberado": liberado,
        "liberacao_em": _iso(prova.liberacao_em),
        "gabarito": _gabarito_efetivo(prova) if liberado else None,
    }

