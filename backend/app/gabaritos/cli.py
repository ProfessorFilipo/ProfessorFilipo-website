"""
Linha de comando do corretor de grades. Rode a partir da pasta backend/,
com o ambiente virtual ativo (o .env desta pasta aponta para o banco):

    python -m app.gabaritos.cli criar-professor --usuario filipo --email filipo.mor@gmail.com
    python -m app.gabaritos.cli criar-professor --usuario filipo --redefinir
    python -m app.gabaritos.cli encerrar-sessoes --usuario filipo

A senha é digitada sem aparecer na tela. Não existe cadastro pela web:
este comando é o único jeito de criar ou trocar a senha do professor.
"""
import argparse
import getpass
import sys

from app.core.database import SessionLocal
from app.gabaritos.modelos import SessaoAdmin
from app.gabaritos.seguranca import agora, hash_senha
from app.models.admin_user import AdminUser

TAMANHO_MIN_SENHA = 12


def _pedir_senha() -> str:
    senha = getpass.getpass(f"Nova senha (mínimo {TAMANHO_MIN_SENHA} caracteres): ")
    if len(senha) < TAMANHO_MIN_SENHA:
        sys.exit(f"Senha curta demais: use pelo menos {TAMANHO_MIN_SENHA} caracteres.")
    if getpass.getpass("Repita a senha: ") != senha:
        sys.exit("As duas senhas não conferem. Nada foi alterado.")
    return senha


def _encerrar_sessoes(db, usuario_id: int) -> int:
    return (
        db.query(SessaoAdmin)
        .filter(SessaoAdmin.admin_user_id == usuario_id, SessaoAdmin.revoked_at.is_(None))
        .update({SessaoAdmin.revoked_at: agora()}, synchronize_session=False)
    )


def criar_professor(args: argparse.Namespace) -> None:
    with SessionLocal() as db:
        usuario = db.query(AdminUser).filter(AdminUser.username == args.usuario).first()
        if usuario is not None and not args.redefinir:
            sys.exit(f"O usuário '{args.usuario}' já existe. Para trocar a senha, repita o comando com --redefinir.")
        if usuario is None and args.redefinir:
            sys.exit(f"O usuário '{args.usuario}' não existe. Para criá-lo, rode sem --redefinir e com --email.")
        if usuario is None and not args.email:
            sys.exit("Para criar o usuário, informe também --email.")
        if args.email:
            dono = db.query(AdminUser).filter(AdminUser.email == args.email).first()
            if dono is not None and dono is not usuario:
                sys.exit(f"O e-mail {args.email} já pertence ao usuário '{dono.username}'.")
        senha = _pedir_senha()
        if usuario is None:
            db.add(AdminUser(username=args.usuario, email=args.email, password_hash=hash_senha(senha)))
            db.commit()
            print(f"Usuário '{args.usuario}' criado. Já dá para entrar em /gabaritos/corretor/.")
            return
        usuario.password_hash = hash_senha(senha)
        if args.email:
            usuario.email = args.email
        encerradas = _encerrar_sessoes(db, usuario.id)
        db.commit()
        print(f"Senha de '{args.usuario}' trocada. {encerradas} sessão(ões) aberta(s) encerrada(s).")


def encerrar_sessoes(args: argparse.Namespace) -> None:
    with SessionLocal() as db:
        usuario = db.query(AdminUser).filter(AdminUser.username == args.usuario).first()
        if usuario is None:
            sys.exit(f"O usuário '{args.usuario}' não existe.")
        encerradas = _encerrar_sessoes(db, usuario.id)
        db.commit()
        print(f"{encerradas} sessão(ões) de '{args.usuario}' encerrada(s). Os aparelhos vão pedir login de novo.")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m app.gabaritos.cli", description="Corretor de grades: usuários do professor.")
    sub = parser.add_subparsers(dest="comando", required=True)

    p_criar = sub.add_parser("criar-professor", help="cria o usuário do professor ou troca a senha")
    p_criar.add_argument("--usuario", required=True)
    p_criar.add_argument("--email")
    p_criar.add_argument("--redefinir", action="store_true", help="troca a senha de um usuário existente")
    p_criar.set_defaults(func=criar_professor)

    p_sair = sub.add_parser("encerrar-sessoes", help="encerra todas as sessões abertas de um usuário")
    p_sair.add_argument("--usuario", required=True)
    p_sair.set_defaults(func=encerrar_sessoes)

    args = parser.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
