"""
Corretor de grades: login do professor, provas guardadas no servidor e
liberação do gabarito para os alunos depois do término da prova.

Tudo desta funcionalidade fica neste pacote; o resto do backend só registra
o `router` em app/main.py. Especificação:
docs/corretor-grades-especificacao-tecnica.md
"""
from app.gabaritos.rotas import router

__all__ = ["router"]
