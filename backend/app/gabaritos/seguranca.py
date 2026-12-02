"""
Senhas, tokens de sessão e a dependência que exige o professor logado.

- Senha: scrypt da biblioteca padrão (sem dependência nova), no formato
  scrypt$<n>$<r>$<p>$<sal>$<hash>.
- Sessão: token aleatório enviado no cabeçalho "Authorization: Bearer ...".
  O banco guarda só o SHA-256 dele. Cabeçalho, e não cookie, porque a API
  fica no domínio run.app, diferente de filipomor.com.
"""
import base64
import hashlib
import hmac
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.gabaritos.modelos import SessaoAdmin
from app.models.admin_user import AdminUser

SCRYPT_N, SCRYPT_R, SCRYPT_P, SCRYPT_DKLEN = 2**14, 8, 1, 32
SCRYPT_MAXMEM = 64 * 1024 * 1024
DURACAO_SESSAO = timedelta(days=7)


def agora() -> datetime:
    return datetime.now(timezone.utc)


def utc(dt: datetime | None) -> datetime | None:
    """O Postgres devolve datas com fuso; o SQLite dos testes, sem. Gravamos sempre em UTC."""
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode("ascii").rstrip("=")


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def hash_senha(senha: str) -> str:
    sal = secrets.token_bytes(16)
    dk = hashlib.scrypt(senha.encode("utf-8"), salt=sal, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P,
                        dklen=SCRYPT_DKLEN, maxmem=SCRYPT_MAXMEM)
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${_b64(sal)}${_b64(dk)}"


def verificar_senha(senha: str, armazenado: str) -> bool:
    try:
        alg, n, r, p, sal, dk = armazenado.split("$")
        if alg != "scrypt":
            return False
        esperado = _unb64(dk)
        calculado = hashlib.scrypt(senha.encode("utf-8"), salt=_unb64(sal), n=int(n), r=int(r), p=int(p),
                                   dklen=len(esperado), maxmem=SCRYPT_MAXMEM)
        return hmac.compare_digest(calculado, esperado)
    except (ValueError, TypeError):
        return False


_hash_ficticio: str | None = None


def hash_ficticio() -> str:
    """Hash usado quando o usuário não existe: o tempo de resposta não revela quem existe."""
    global _hash_ficticio
    if _hash_ficticio is None:
        _hash_ficticio = hash_senha(secrets.token_urlsafe(24))
    return _hash_ficticio


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def novo_token() -> tuple[str, str]:
    """Devolve (token para o navegador, hash para o banco)."""
    token = secrets.token_urlsafe(32)
    return token, hash_token(token)


@dataclass
class Professor:
    usuario: AdminUser
    sessao: SessaoAdmin


def _token_do_cabecalho(request: Request) -> str | None:
    tipo, _, valor = request.headers.get("Authorization", "").partition(" ")
    valor = valor.strip()
    if tipo.lower() != "bearer" or not valor or len(valor) > 200:
        return None
    return valor


def _nao_autorizado(mensagem: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=mensagem,
                         headers={"WWW-Authenticate": "Bearer"})


def exigir_professor(request: Request, db: Session = Depends(get_db)) -> Professor:
    """Dependência das rotas do professor: exige um token de sessão válido."""
    token = _token_do_cabecalho(request)
    if token is None:
        raise _nao_autorizado("Faça login para continuar.")
    sessao = db.query(SessaoAdmin).filter(SessaoAdmin.token_hash == hash_token(token)).first()
    expira = utc(sessao.expires_at) if sessao is not None else None
    if sessao is None or sessao.revoked_at is not None or expira is None or expira <= agora():
        raise _nao_autorizado("Sua sessão terminou. Faça login de novo.")
    usuario = db.get(AdminUser, sessao.admin_user_id)
    if usuario is None:
        raise _nao_autorizado("Sua sessão terminou. Faça login de novo.")
    return Professor(usuario=usuario, sessao=sessao)
