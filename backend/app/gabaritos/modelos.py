"""
Tabelas do corretor de grades. Criadas no Neon por
database/2026-12-corretor-grades.sql (o backend não cria tabelas sozinho).
"""
from sqlalchemy import JSON, Column, DateTime, ForeignKey, Integer, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import func

from app.core.database import Base
from app.models.admin_user import AdminUser  # noqa: F401 (registra a tabela admin_users, alvo das FKs)

# JSONB no Postgres; JSON comum no SQLite dos testes
JsonDoc = JSON().with_variant(JSONB(), "postgresql")


class SessaoAdmin(Base):
    """Uma linha por login. Só o hash SHA-256 do token é gravado."""

    __tablename__ = "admin_sessions"

    id = Column(Integer, primary_key=True)
    admin_user_id = Column(Integer, ForeignKey("admin_users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash = Column(String(64), nullable=False, unique=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    expires_at = Column(DateTime(timezone=True), nullable=False)
    revoked_at = Column(DateTime(timezone=True), nullable=True)


class ProvaGabarito(Base):
    """Uma linha por prova: o JSON da grade, ajustes de gabarito e o horário de liberação."""

    __tablename__ = "provas_gabarito"

    id = Column(String(80), primary_key=True)  # campo "documento" do JSON
    codcred = Column(String(30), nullable=True)
    turma = Column(String(30), nullable=True)
    data_prova = Column(String(10), nullable=True)  # como vem no QR: dd/mm/aaaa
    config = Column(JsonDoc, nullable=False)
    ajustes = Column(JsonDoc, nullable=False, default=dict)  # {"item": "B"} ou {"item": "#"} (anulada)
    liberacao_em = Column(DateTime(timezone=True), nullable=True)  # NULL = não liberado
    created_by = Column(Integer, ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())
