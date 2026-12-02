"""
Testes do corretor de grades: rodam com SQLite em memória e captcha simulado,
sem tocar no Neon nem no Cloudflare, e sem carregar o app inteiro (assim não
dependem das bibliotecas do WeasyPrint).

    cd backend
    python -m pip install -r requirements-dev.txt
    python -m pytest
"""
import os

# Antes de qualquer import de app.*: o banco dos testes é um SQLite em memória
os.environ["DATABASE_URL"] = "sqlite+pysqlite:///:memory:"

import pytest  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from slowapi import _rate_limit_exceeded_handler  # noqa: E402
from slowapi.errors import RateLimitExceeded  # noqa: E402
from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

from app.core.database import Base, get_db  # noqa: E402
from app.core.limiter import limiter  # noqa: E402
from app.gabaritos import captcha, router  # noqa: E402
from app.gabaritos.modelos import ProvaGabarito, SessaoAdmin  # noqa: E402
from app.gabaritos.seguranca import hash_senha  # noqa: E402
from app.models.admin_user import AdminUser  # noqa: E402
from apoio import CAPTCHA_OK, SENHA  # noqa: E402

@pytest.fixture()
def Sessao():
    engine = create_engine("sqlite+pysqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=[AdminUser.__table__, SessaoAdmin.__table__, ProvaGabarito.__table__])
    yield sessionmaker(bind=engine, autoflush=False)
    engine.dispose()


@pytest.fixture()
def client(Sessao, monkeypatch):
    app = FastAPI()
    app.state.limiter = limiter
    app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
    app.include_router(router)

    def db_de_teste():
        db = Sessao()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = db_de_teste

    acoes: list[str] = []

    def captcha_simulado(token, ip, acao):
        acoes.append(acao)
        return token == CAPTCHA_OK

    monkeypatch.setattr(captcha, "verificar_captcha", captcha_simulado)
    limiter.reset()
    with TestClient(app) as c:
        c.acoes_captcha = acoes
        yield c
    limiter.reset()


@pytest.fixture()
def professor(Sessao):
    with Sessao() as db:
        usuario = AdminUser(username="filipo", email="Filipo@Example.com", password_hash=hash_senha(SENHA))
        db.add(usuario)
        db.commit()
        return usuario.id


@pytest.fixture()
def token(client, professor):
    r = client.post("/gabaritos/login", json={"usuario": "filipo", "senha": SENHA, "captcha": CAPTCHA_OK})
    assert r.status_code == 200, r.text
    return r.json()["token"]
