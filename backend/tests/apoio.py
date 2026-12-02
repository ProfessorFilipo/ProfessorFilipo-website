"""Constantes e funções de apoio dos testes do corretor de grades."""
CAPTCHA_OK = "captcha-valido"
SENHA = "senha-de-teste-bem-longa"


def auth(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def config_exemplo(documento: str = "TESTE2026", gabarito: dict | None = None, itens=("1", "2", "3")) -> dict:
    """JSON de grade sintético (não usa gabaritos reais: o repositório é público)."""
    gabarito = gabarito or {"1": "B", "2": "C", "3": "A"}
    letras = ["A", "B", "C"]
    return {
        "documento": documento,
        "page_mm": [210, 297],
        "fiducials": {k: {"center": c, "size": 7.0} for k, c in
                      {"TL": [15.5, 15.5], "TR": [194.5, 15.5], "BL": [15.5, 281.5], "BR": [194.5, 281.5]}.items()},
        "answers": {
            "questions": len(itens), "letters": letras, "bubble_radius": 2.9,
            "bubbles": {it: {L: [36.0 + 10 * j, 135.0 + 11.5 * i] for j, L in enumerate(letras)}
                        for i, it in enumerate(itens)},
        },
        "gabarito": {it: gabarito[it] for it in itens},
        "pesos": {it: 1.0 for it in itens},
        "qr": {"parametros": {"codcred": "00000-0", "turma": "999", "data": "01/12/2026",
                              "professor": "Teste", "id": documento}},
    }
